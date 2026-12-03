
const ALLOWED_HOSTS = new Set([
  "eulliyans-portfolio.netlify.app"
]);

const MAX_HTML_SIZE = 1_000_000;

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function validateUrl(input) {
  try {
    const url = new URL(input);

    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (url.port && url.port !== "443") return null;

    if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) {
      return null;
    }

    return url;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return jsonResponse(
        { error: "Method not allowed." },
        405
      );
    }

    const secret = request.headers.get("x-worker-secret");

    if (!env.WORKER_API_SECRET || secret !== env.WORKER_API_SECRET) {
      return jsonResponse(
        { error: "Unauthorized." },
        401
      );
    }

    try {
      const body = await request.json();
      const url = validateUrl(body?.url);

      if (!url) {
        return jsonResponse(
          { error: "Website URL is not allowed." },
          400
        );
      }

      const response = await fetch(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: {
          "User-Agent": "EULLIYAN-AI-Website-Analyzer/1.0",
          "Accept": "text/html"
        }
      });

      if (response.status >= 300 && response.status < 400) {
        return jsonResponse(
          { error: "Website redirects are not supported." },
          502
        );
      }

      if (!response.ok) {
        return jsonResponse(
          { error: `Website returned status ${response.status}.` },
          502
        );
      }

      const contentType = (
        response.headers.get("content-type") || ""
      ).split(";")[0].trim().toLowerCase();

      if (contentType !== "text/html") {
        return jsonResponse(
          { error: "Website did not return HTML." },
          502
        );
      }

      const reader = response.body?.getReader();

      if (!reader) {
        return jsonResponse(
          { error: "Could not read website response." },
          502
        );
      }

      const chunks = [];
      let totalSize = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) break;
          if (!value) continue;

          totalSize += value.length;

          if (totalSize > MAX_HTML_SIZE) {
            await reader.cancel();

            return jsonResponse(
              { error: "Website HTML is too large." },
              413
            );
          }

          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }

      const htmlBytes = new Uint8Array(totalSize);
      let offset = 0;

      for (const chunk of chunks) {
        htmlBytes.set(chunk, offset);
        offset += chunk.length;
      }

      const html = new TextDecoder().decode(htmlBytes);

      return jsonResponse({
        success: true,
        url: url.toString(),
        html
      });

    } catch (error) {
      console.error("Secure fetch error:", error);

      return jsonResponse(
        { error: "Website fetching failed or timed out." },
        502
      );
    }
  }
};
