
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@^1";

const OWNER_ID = "da203003-ec49-4675-8c6a-740f5fd3b6c5";

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {

    // Owner-only access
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

    try {
      const { message } = await req.json();

      if (typeof message !== "string" || !message.trim()) {
        return Response.json(
          { error: "Please enter a message." },
          { status: 400 }
        );
      }

      if (message.length > 4000) {
        return Response.json(
          { error: "Message is too long." },
          { status: 400 }
        );
      }

      const apiKey = Deno.env.get("GEMINI_API_KEY");

      if (!apiKey) {
        return Response.json(
          { error: "Gemini API key is not configured." },
          { status: 500 }
        );
      }

      // Read latest owner data from Supabase
      // ctx.supabase follows the signed-in owner's RLS policies.
      const [
        profileResult,
        knowledgeResult,
        clientsResult,
        tasksResult,
        projectsResult
      ] = await Promise.all([

        ctx.supabase
          .from("owner_profile")
          .select("*")
          .limit(1),

        ctx.supabase
          .from("knowledge_items")
          .select("*")
          .limit(50),

        ctx.supabase
          .from("client_leads")
          .select("*")
          .limit(100),

        ctx.supabase
          .from("client_tasks")
          .select("*")
          .limit(100),

        ctx.supabase
          .from("personal_projects")
          .select("*")
          .limit(100)

      ]);

      // Stop if any database query fails.
      const dbResults = [
        profileResult,
        knowledgeResult,
        clientsResult,
        tasksResult,
        projectsResult
      ];

      const dbError = dbResults.find(result => result.error);

      if (dbError) {
        console.error("Database read error:", dbError.error);

        return Response.json(
          { error: "Could not read dashboard data. Please check database permissions and table columns." },
          { status: 500 }
        );
      }

      const profile = profileResult.data?.[0] ?? null;

      const knowledge = (knowledgeResult.data ?? [])
        .filter((item: any) =>
          item.is_active !== false && item.active !== false
        );

      const clients = clientsResult.data ?? [];

      // Match each task with its actual client.
      const clientMap = new Map(
        clients.map((client: any) => [
          client.id,
          client.business_name
        ])
      );

      const tasks = (tasksResult.data ?? []).map((task: any) => ({
        ...task,
        client_name: task.client_id
          ? clientMap.get(task.client_id) ?? null
          : null
      }));

      const projects = projectsResult.data ?? [];

      // Give Gemini the latest database information.
      const ownerContext = {
        owner_profile: profile,
        knowledge_items: knowledge,
        saved_clients: clients,
        client_tasks: tasks,
        personal_projects: projects
      };

      const systemInstruction = `
You are EULLIYAN AI, the owner's personal business assistant.

OWNER DATA:
${JSON.stringify(ownerContext)}

IMPORTANT RULES:

1. Use the supplied database information when answering questions about the owner's profile, skills, knowledge, clients, tasks and projects.

2. The database information above is the latest available snapshot for this request.

3. Never invent client names, task details, project information, dates or counts.

4. For every task, use ONLY its client_name field to identify the client.
If client_name is null, clearly say that the task has no matching client name or its client could not be identified.
Never guess a client from another task.

5. Distinguish between:
- knowledge_items: the owner's stored professional knowledge.
- personal_projects: projects saved in the dashboard.

6. Count records from the supplied arrays. Do not confuse knowledge items with dashboard projects.

7. If information is missing, say so honestly.

8. Explain technical topics simply and step by step.

9. Reply in the language the owner uses.

10. Never send messages, submit proposals, spend money, accept contracts or perform external actions.

11. Always ask the owner before sensitive actions.

12. You are read-only. Never claim that you changed database records.

Be helpful, accurate and honest.
`;

      const geminiResponse = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: systemInstruction }]
            },
            contents: [{
              role: "user",
              parts: [{ text: message.trim() }]
            }],
            generationConfig: {
              temperature: 0.3,
              maxOutputTokens: 1500
            }
          })
        }
      );

      if (!geminiResponse.ok) {
        console.error(
          "Gemini API status:",
          geminiResponse.status
        );

        return Response.json(
          {
            error: geminiResponse.status === 429
              ? "Gemini usage limit reached. Please try later."
              : "Gemini service could not complete the request."
          },
          { status: 502 }
        );
      }

      const result = await geminiResponse.json();

      const reply = result.candidates?.[0]?.content?.parts
        ?.map((part: { text?: string }) => part.text || "")
        .join("");

      if (!reply) {
        return Response.json(
          { error: "Gemini returned an empty response." },
          { status: 502 }
        );
      }

      return Response.json({ reply });

    } catch (error) {
      console.error("Chat function error:", error);

      return Response.json(
        { error: "Something went wrong. Please try again." },
        { status: 500 }
      );
    }
  })
};
