const clean = value => typeof value === "string" ? value.trim() : ""

// https://platform.minimax.cn/docs/api-reference/errorcode
const statuses = new Map([
  [1004,401], [2049,401], [2038,403], [2057,403], [2061,403],
  [1008,402], [2053,402], [1002,429], [2056,429], [2062,429],
  [1001,504], [2066,504], [2064,503]
])

function failure(status, code, retryAfter) {
  const detail = Number.isSafeInteger(code) ? " (code " + code + ")" : ""
  const error = new Error("MiniMax search failed: " + status + detail)
  error.status = status
  if (/^\d{1,6}$/.test(retryAfter)) error.retryAfter = retryAfter
  return error
}

// Keep both hosts fixed. Magpie supplies a separate key for each search entry.
async function search(endpoint, {query, count, key}, ctx = {}) {
  const q = clean(query)
  const token = clean(key)
  if (!q) return []
  if (!token || /\s/.test(token)) throw failure(401)
  if (q.includes(token)) throw failure(400)
  const timeout = AbortSignal.timeout(15000)
  const signal = ctx.abort ? AbortSignal.any([ctx.abort, timeout]) : timeout
  let response, data
  try {
    response = await fetch(endpoint, {
      method: "POST", redirect: "error", signal,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "MM-API-Source": "Minimax-MCP"
      },
      body: JSON.stringify({q})
    })
    if (response.ok) data = await response.json()
    else await response.body?.cancel().catch(() => {})
  } catch {
    // Don't include the request, key, upstream error body or query in diagnostics.
    throw failure(signal.aborted ? 504 : 502)
  }
  const retryAfter = response.headers.get("retry-after")
  if (!response.ok) throw failure(response.status, undefined, retryAfter)
  const code = data?.base_resp?.status_code
  if (code !== 0) {
    const status = statuses.get(code)
    throw failure(status ?? 502, code, retryAfter)
  }
  if (!Array.isArray(data.organic)) throw failure(502)
  const limit = Number.isInteger(count) && count > 0 ? count : 6
  const results = [], seen = new Set()
  for (const entry of data.organic) {
    const title = clean(entry?.title)
    let url
    try { url = new URL(clean(entry?.link)) } catch { continue }
    if (!title || !["http:", "https:"].includes(url.protocol) || url.username || url.password) continue
    const text = clean(entry.snippet)
    const age = clean(entry.date)
    // Even a successful response must not pass a reflected credential to the model.
    let decoded
    try { decoded = decodeURIComponent(url.href) } catch { decoded = url.href }
    if ([title, text, age, url.href, decoded].some(v => v.includes(token))) continue
    const id = url.href.split("#")[0]
    if (seen.has(id)) continue
    seen.add(id)
    results.push({title, url: url.href, text, age})
    if (results.length >= limit) break
  }
  return results
}

export default async () => ({
  search: {
    "m-plan-cn": {
      name: "MiniMax M Plan (中国区)",
      keysURL: "https://platform.minimax.cn/docs/m-plan/mcp-guide",
      execute: (args, ctx) => search("https://api.minimax.cn/v1/coding_plan/search", args, ctx)
    },
    "m-plan-global": {
      name: "MiniMax M Plan (Global)",
      keysURL: "https://platform.minimax.io/docs/m-plan/mcp-guide",
      execute: (args, ctx) => search("https://api.minimax.io/v1/coding_plan/search", args, ctx)
    }
  }
})
