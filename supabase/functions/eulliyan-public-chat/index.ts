
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ALLOWED_ORIGINS = [
  "https://eulliyans-portfolio.netlify.app",
  "https://eulliyans.github.io"
];

const PROFILE = `
Name: EULLIYAN
Brand: EULLIYAN'S
Tagline: Build, Create, Preserve
Role: Web Developer | Digital Creator | Problem Solver

Skills: HTML, CSS, JavaScript, responsive websites,
website modification and maintenance, GitHub, Supabase.

Projects:
Digital Mosque Prayer Board:
https://eulliyans.github.io/masjid-prayer-board/

Fawaz Cafeteria:
https://eulliyans.github.io/Fawaz-Cafeteria/

Bufia Zamzam:
https://eulliyans.github.io/Bufia-Zamzam/


Portfolio:
https://eulliyans-portfolio.netlify.app/
`;

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";

  const headers = {
    "Access-Control-Allow-Origin":
      ALLOWED_ORIGINS.includes(origin) ? origin : "null",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin"
  };

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers });
  }

  if (!ALLOWED_ORIGINS.includes(origin)) {
    return Response.json(
      { error: "Origin not allowed." },
      { status: 403, headers }
    );
  }

  if (req.method !== "POST") {
    return Response.json(
      { error: "Method not allowed." },
      { status: 405, headers }
    );
  }

  try {
    const body = await req.json();
    const message = body?.message;

    if (
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 1000
    ) {
      return Response.json(
        { error: "Invalid message." },
        { status: 400, headers }
      );
    }

    const ip = req.headers.get("cf-connecting-ip")?.trim();
    if (!ip) {
      return Response.json(
        { error: "Unable to identify visitor." },
        { status: 503, headers }
      );
    }
    const hashBuffer = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(ip)
    );
    const keyHash = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return Response.json(
        { error: "Rate limit service unavailable." },
        { status: 503, headers }
      );
    }
    const limitResponse = await fetch(
      `${supabaseUrl}/rest/v1/rpc/check_public_chat_limit`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceKey,
          "Authorization": `Bearer ${serviceKey}`
        },
        body: JSON.stringify({
          p_key_hash: keyHash,
          p_limit: 5,
          p_window_seconds: 60
        })
      }
    );
    if (!limitResponse.ok) {
      return Response.json(
        { error: "Rate limit check failed." },
        { status: 503, headers }
      );
    }
    const allowed = await limitResponse.json();
    if (allowed !== true) {
      return Response.json(
        { error: "Too many messages. Please wait one minute." },
        { status: 429, headers }
      );
    }

    const apiKey = Deno.env.get("GEMINI_API_KEY");

    if (!apiKey) {
      return Response.json(
        { error: "AI service not configured." },
        { status: 500, headers }
      );
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: {
            parts: [{
              text: `You are EULLIYAN's public portfolio assistant.
Answer politely and naturally.
Use only the public profile below.
Never invent skills, clients or experience.
Never reveal private information.
If you do not know, say so honestly.
Reply in simple Bengali or English according to the visitor's language.

PUBLIC PROFILE:
${PROFILE}`
            }]
          },
          contents: [{
            parts: [{ text: message.trim() }]
          }]
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      return Response.json(
        { error: "AI service temporarily unavailable." },
        { status: 502, headers }
      );
    }

    const reply = result?.candidates?.[0]?.content?.parts
      ?.map((part: { text?: string }) => part.text || "")
      .join("")
      .trim();

    if (!reply) {
      return Response.json(
        { error: "No response received." },
        { status: 502, headers }
      );
    }

    return Response.json({ reply }, { headers });

  } catch {
    return Response.json(
      { error: "Something went wrong." },
      { status: 500, headers }
    );
  }
});
