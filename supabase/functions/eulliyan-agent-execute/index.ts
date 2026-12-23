
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@^1";

const OWNER_ID = "da203003-ec49-4675-8c6a-740f5fd3b6c5";

function getPublicUrl(value: unknown): URL | null {
  try {
    if (typeof value !== "string") return null;

    const url = new URL(value);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443")
    ) return null;

    const host = url.hostname.toLowerCase();

    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      !host.includes(".") ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.includes(":")
    ) return null;

    return url;
  } catch {
    return null;
  }
}

async function isPublicHost(url: URL): Promise<boolean> {
  try {
    const [ipv4, ipv6] = await Promise.all([
      Deno.resolveDns(url.hostname, "A"),
      Deno.resolveDns(url.hostname, "AAAA")
    ]);

    if (!ipv4.length || ipv6.length) return false;

    for (const ip of ipv4) {
      const p = ip.split(".").map(Number);

      if (
        p.length !== 4 ||
        p.some(n => !Number.isInteger(n) || n < 0 || n > 255)
      ) return false;

      const [a, b] = p;

      if (
        a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && [0, 2, 88, 168].includes(b)) ||
        (a === 198 && [18, 19, 51].includes(b)) ||
        (a === 203 && b === 0)
      ) return false;
    }

    return true;
  } catch {
    return false;
  }
}

function extractWebsiteInfo(html: string) {
  const clean = (value: string, max: number) =>
    value.replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);

  const meta = (key: string) => {
    const tags = html.match(/<meta\b[^>]*>/gi) || [];

    for (const tag of tags) {
      const name = tag.match(/\bname=["']description["']/i);
      const property = tag.match(
        new RegExp(`\\bproperty=["']${key}["']`, "i")
      );

      if (key === "description" ? name : property) {
        return tag.match(/\bcontent=["']([^"']*)["']/i)?.[1] || "";
      }
    }

    return "";
  };

  return {
    title: clean(
      html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "",
      200
    ),
    description: clean(meta("description"), 500),
    headings: [...html.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)]
      .slice(0, 15)
      .map(m => clean(m[1], 160)),
    h1Count: (html.match(/<h1\b[^>]*>/gi) || []).length,
    imageCount: (html.match(/<img\b[^>]*>/gi) || []).length,
    imagesMissingAlt: (html.match(/<img\b[^>]*>/gi) || [])
      .filter(tag => !/\balt=["'][^"']+["']/i.test(tag)).length
  };
}

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (ctx.userClaims?.id !== OWNER_ID) {
      return Response.json(
        { error: "Owner access required." },
        { status: 403 }
      );
    }

    if (req.method !== "POST") {
      return Response.json(
        { error: "Method not allowed." },
        { status: 405 }
      );
    }

    let requestId: string | null = null;
    let claimed = false;

    try {
      const body = await req.json().catch(() => null);
      requestId = body?.request_id;

      if (
        typeof requestId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
      ) {
        return Response.json(
          { error: "A valid request_id is required." },
          { status: 400 }
        );
      }

      const { data: request, error: claimError } =
        await ctx.supabase.rpc("claim_agent_approval", {
          p_request_id: requestId
        });

      if (claimError || !request?.success) {
        return Response.json(
          { error: claimError?.message || "Approval claim failed." },
          { status: 409 }
        );
      }

      claimed = true;

      if (request.requested_action !== "analyze_website") {
        throw new Error("This executor does not support that action.");
      }

      const url = getPublicUrl(request.details?.url);

      if (!url || !(await isPublicHost(url))) {
        throw new Error("Invalid or non-public website URL.");
      }

      const workerUrl = Deno.env.get("WORKER_URL");
      const workerSecret = Deno.env.get("WORKER_API_SECRET");

      if (!workerUrl || !workerSecret) {
        throw new Error("Secure website fetch service is not configured.");
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);

      let html: string;

      try {
        const response = await fetch(workerUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-worker-secret": workerSecret
          },
          body: JSON.stringify({ url: url.toString() }),
          signal: controller.signal
        });

        const result = await response.json().catch(() => null);

        if (
          !response.ok ||
          result?.success !== true ||
          typeof result?.html !== "string"
        ) {
          throw new Error("Secure website fetching failed.");
        }

        html = result.html;
      } finally {
        clearTimeout(timeout);
      }

      const analysis = extractWebsiteInfo(html);

      const { error: completeError } = await ctx.supabase.rpc(
        "complete_agent_execution",
        {
          p_request_id: requestId,
          p_success: true,
          p_result: {
            tool: "analyze_website",
            website: url.toString(),
            analysis
          }
        }
      );

      if (completeError) {
        throw new Error("Could not save execution result.");
      }

      return Response.json({
        success: true,
        status: "executed",
        result: analysis
      });

    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Execution failed.";

      if (claimed && requestId) {
        await ctx.supabase.rpc("complete_agent_execution", {
          p_request_id: requestId,
          p_success: false,
          p_result: { error: message }
        });
      }

      return Response.json(
        { success: false, error: message },
        { status: 400 }
      );
    }
  })
};
