/**
 * Cloudflare Pages Function: GET /api/health
 */
export async function onRequestGet() {
  return new Response(
    JSON.stringify({ ok: true, airport: "EGPH", runtime: "cloudflare-pages" }),
    {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    }
  );
}
