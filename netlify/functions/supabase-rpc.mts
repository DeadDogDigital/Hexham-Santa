const SUPABASE_URL = "https://atewdukqcmsamcdcdrvx.supabase.co";
const SUPABASE_KEY = Netlify.env.get("SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_1IouD0L-dhVbFlDtSYSXow_Q3OvIJor";

export default async (request: Request) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    const payload = await request.json();
    const name = payload?.name;
    const body = payload?.body;

    if (typeof name !== "string" || !/^[a-z_]+$/.test(name)) {
      return Response.json({ error: "Invalid RPC name." }, { status: 400 });
    }

    const upstream = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body || {}),
    });

    const responseBody = await upstream.text();
    return new Response(responseBody, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "RPC proxy failed." },
      { status: 500 },
    );
  }
};
