import test from "node:test"
import assert from "node:assert/strict"
import plugin from "./index.mjs"

const api = (await plugin()).search["m-plan-cn"]
const input = {key:"dummy-key",query:"中文 搜索",count:2}
const page = {title:" 页面 ",link:"https://example.org/doc",snippet:" 摘要 ",date:"昨天"}
const good = organic => Response.json({base_resp:{status_code:0},organic})

test("China API, bearer key, no redirects, valid deduplicated pages in order", async t=>{
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    assert.equal(url,"https://api.minimax.cn/v1/coding_plan/search")
    assert.equal(opts.headers.Authorization,"Bearer dummy-key")
    assert.equal(opts.redirect,"error")
    assert.equal(opts.method,"POST")
    assert.deepEqual(JSON.parse(opts.body),{q:"中文 搜索"})
    return good([null,{},...["javascript:void(0)","file:///tmp","https://dummy:password@example.invalid"].map(link=>({...page,link})),
      page,{...page,link:page.link+"#x"},{...page,link:page.link+"2"},{...page,link:page.link+"3"}])
  })
  const pages=await api.execute({...input,url:"https://untrusted.invalid"})
  assert.deepEqual(pages,[page.link,page.link+"2"].map(url=>({title:"页面",url,text:"摘要",age:"昨天"})))
})

test("no request without query or credential",async t=>{
  const f=t.mock.method(globalThis,"fetch",()=>{throw Error()})
  assert.deepEqual(await api.execute({...input,query:" "}),[])
  await assert.rejects(api.execute({...input,key:""}),{status:401})
  assert.equal(f.mock.callCount(),0)
})

test("empty lists allow fallback", async t=>{
  t.mock.method(globalThis,"fetch",async()=>good([]))
  assert.deepEqual(await api.execute(input),[])
})

for (const [code,status] of [[1004,401],[1002,429],[1008,402],[2038,403],[2056,429],[2062,429],[2057,403],[2053,402],[9876,502]]) {
  test("API code "+code,async t=>{
    t.mock.method(globalThis,"fetch",async()=>Response.json({base_resp:{status_code:code,status_msg:input.key}}))
    await assert.rejects(api.execute(input),e=>e.status===status && !e.message.includes(input.key))
  })
}

for(const status of [401,402,403,429,503]){
  test("HTTP "+status+" without leaking response body",async t=>{
    t.mock.method(globalThis,"fetch",async()=>new Response(input.key,{status,headers:{"Retry-After":"60"}}))
    await assert.rejects(api.execute(input),e=>e.status===status && e.retryAfter==="60" && !e.message.includes(input.key))
  })
}

test("abort signal and network error redaction",async t=>{
  t.mock.method(globalThis,"fetch",async (_,opts)=>{opts.signal.throwIfAborted();throw Error(input.key)})
  await assert.rejects(api.execute(input,{abort:AbortSignal.abort()}),{status:504})
  await assert.rejects(api.execute(input),e=>e.status===502 && !e.message.includes(input.key))
})

test("malformed responses",async t=>{
  const replies=[Response.json({}),Response.json({base_resp:{status_code:0}}),new Response("broken")]
  t.mock.method(globalThis,"fetch",async()=>replies.pop())
  for(let i=0;i<3;i++) await assert.rejects(api.execute(input),{status:502})
})

const globalApi = (await plugin()).search["m-plan-global"]
const globalInput = {...input, key:"dummy-global-credential", query:"sample query"}
test("concurrent searches use independent regional endpoints and keys",async t=>{
  const calls=[]
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    calls.push([url,opts.headers.Authorization,opts.redirect,JSON.parse(opts.body)])
    return good([page])
  })
  await Promise.all([
    api.execute({...input,url:"https://api.minimax.io"}),
    globalApi.execute({...globalInput,url:"https://api.minimax.cn"})
  ])
  assert.deepEqual(calls,[
    ["https://api.minimax.cn/v1/coding_plan/search","Bearer "+input.key,"error",{q:input.query}],
    ["https://api.minimax.io/v1/coding_plan/search","Bearer "+globalInput.key,"error",{q:globalInput.query}]
  ])
})
test("global call cannot borrow a China key when no key is supplied",async t=>{
  const blocked=t.mock.method(globalThis,"fetch",async()=>good([]))
  await assert.rejects(globalApi.execute({query:"sample"}),{status:401})
  assert.equal(blocked.mock.callCount(),0)
})
test("a refused Global key never triggers a second request",async t=>{
  const f=t.mock.method(globalThis,"fetch",async()=>new Response(globalInput.key,{status:401}))
  await assert.rejects(globalApi.execute(globalInput),e=>e.status===401 && !e.message.includes(globalInput.key))
  assert.equal(f.mock.callCount(),1)
  assert.equal(new URL(f.mock.calls[0].arguments[0]).hostname,"api.minimax.io")
})
for (const [region,provider,params] of [["China",api,input],["Global",globalApi,globalInput]]) {
  test(region+" drops results that echo the key",async t=>{
    const key=params.key
    const link=page.link+"?value="
    t.mock.method(globalThis,"fetch",async()=>good([
      {...page,title:key},{...page,snippet:"unsafe "+key},{...page,date:key},
      {...page,link:link+key},{...page,link:link+"%64"+key.slice(1)},page
    ]))
    const pages=await provider.execute({...params,count:10})
    assert.equal(pages.length,1)
    assert.equal(pages[0].url,page.link)
    assert.ok(!JSON.stringify(pages).includes(key))
  })
  test(region+" prevents duplicating the credential in a query",async t=>{
    const f=t.mock.method(globalThis,"fetch",async()=>good([]))
    await assert.rejects(provider.execute({...params,query:"test "+params.key}),{status:400})
    assert.equal(f.mock.callCount(),0)
  })
}
