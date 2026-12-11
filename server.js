import express from "express";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BedrockAgentRuntimeClient,
  AgenticRetrieveStreamCommand,
} from "@aws-sdk/client-bedrock-agent-runtime";
import {
  BedrockAgentClient,
  StartIngestionJobCommand,
  GetIngestionJobCommand,
} from "@aws-sdk/client-bedrock-agent";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { KB_ID, REGION, BRANCH } from "./config.js";

// Fixed demo inputs (not part of the live-edit file)
const DATA_SOURCE_ID = "YOUR_DATA_SOURCE_ID";
const BUCKET = "YOUR_BUCKET_NAME";
const BRANCHES = ["CSE", "ECE", "Mechanical", "ALL"];
const MAX_BYTES = 5 * 1024 * 1024;

// Stop early with a friendly message if the placeholders were not replaced.
for (const [name, v] of [["KB_ID (config.js)", KB_ID], ["DATA_SOURCE_ID (server.js)", DATA_SOURCE_ID], ["BUCKET (server.js)", BUCKET]]) {
  if (String(v).startsWith("YOUR_")) {
    console.error(`Setup needed: replace the placeholder for ${name}. See README.md, step 3.`);
    process.exit(1);
  }
}

// Credentials come from the default provider chain (AWS_PROFILE / SSO). Never from code.
const runtime = new BedrockAgentRuntimeClient({ region: REGION });
const agent = new BedrockAgentClient({ region: REGION });
const s3 = new S3Client({ region: REGION });

const filter = BRANCH ? { in: { key: "branch", value: [BRANCH, "ALL"] } } : undefined;
const filterLabel = BRANCH ? `branch = ${BRANCH}` : "none";

const app = express();
app.use(express.json({ limit: "10kb" }));
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "public")));
app.use("/vendor/marked.js", (_q, r) => r.sendFile(path.resolve("node_modules/marked/lib/marked.umd.js")));
app.use("/vendor/purify.js", (_q, r) => r.sendFile(path.resolve("node_modules/dompurify/dist/purify.min.js")));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });

// One sync at a time (this process). Also guards against a Bedrock ConflictException.
let activeJobId = null;

app.get("/api/info", (_req, res) =>
  res.json({ region: REGION, kbId: KB_ID, filter: filterLabel, syncing: !!activeJobId, jobId: activeJobId })
);

const sourceName = (md = {}) => {
  const v = md._document_title || md._source_uri || md._document_id || md["x-amz-bedrock-kb-source-uri"] || "";
  return String(v).split("/").pop() || "unknown";
};

app.post("/api/ask", async (req, res) => {
  const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
  if (!query || query.length > 1000) return res.status(400).json({ error: "Enter a question (max 1000 chars)." });
  if (activeJobId) return res.status(409).json({ error: "Sync in progress" });

  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  try {
    const out = await runtime.send(
      new AgenticRetrieveStreamCommand({
        messages: [{ role: "user", content: { text: query } }],
        retrievers: [
          {
            configuration: {
              knowledgeBase: {
                knowledgeBaseId: KB_ID,
                ...(filter && { retrievalOverrides: { filter } }),
              },
            },
          },
        ],
        agenticRetrieveConfiguration: { foundationModelType: "MANAGED", maxAgentIteration: 5 },
        generateResponse: true,
      })
    );
    for await (const ev of out.stream) {
      if (ev.responseEvent) send("token", { text: ev.responseEvent.text });
      else if (ev.traceEvent) {
        const a = ev.traceEvent.attributes || {};
        send("step", { step: a.step, status: a.status, message: a.message,
          queries: (a.actions || []).map((x) => x.retrieve?.inputQuery?.text).filter(Boolean) });
      } else if (ev.result) {
        const sources = (ev.result.results || []).map((r) => ({
          file: sourceName(r.metadata),
          branch: r.metadata?.branch ?? null,
          snippet: (r.content?.text || "").slice(0, 300),
        }));
        send("sources", { sources });
        if (ev.result.generatedResponse?.answer) send("final", { text: ev.result.generatedResponse.answer });
      } else {
        const k = Object.keys(ev)[0];
        send("error", { message: ev[k]?.message || k });
      }
    }
  } catch (e) {
    console.error("ask failed:", e.name);
    send("error", { message: `${e.name}: ${e.message}` });
  }
  send("done", {});
  res.end();
});

app.post("/api/upload", (req, res) => {
  upload.single("file")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "File over 5 MB" : err.message });
    if (activeJobId) return res.status(409).json({ error: "A sync is already in progress", jobId: activeJobId });
    const f = req.file;
    const branch = req.body?.branch;
    if (!f) return res.status(400).json({ error: "Choose a file" });
    if (!BRANCHES.includes(branch)) return res.status(400).json({ error: "Invalid branch" });
    const name = path.basename(f.originalname);
    if (!/^[\w.\- ]+\.(md|pdf)$/i.test(name)) return res.status(400).json({ error: "Only .md or .pdf (simple file names)" });

    activeJobId = "starting"; // claim the lock before any await
    try {
      const isPdf = /\.pdf$/i.test(name);
      await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: name, Body: f.buffer,
        ContentType: isPdf ? "application/pdf" : "text/markdown" }));
      await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: `${name}.metadata.json`,
        Body: JSON.stringify({ metadataAttributes: { branch } }), ContentType: "application/json" }));
      const r = await agent.send(new StartIngestionJobCommand({ knowledgeBaseId: KB_ID, dataSourceId: DATA_SOURCE_ID }));
      activeJobId = r.ingestionJob.ingestionJobId;
      res.json({ ingestionJobId: activeJobId, file: name, branch });
    } catch (e) {
      activeJobId = null;
      console.error("upload failed:", e.name);
      if (e.name === "ConflictException")
        return res.status(409).json({ error: "A sync is already in progress" });
      res.status(500).json({ error: `${e.name}: ${e.message}` });
    }
  });
});

app.get("/api/sync/:id", async (req, res) => {
  try {
    const r = await agent.send(new GetIngestionJobCommand({
      knowledgeBaseId: KB_ID, dataSourceId: DATA_SOURCE_ID, ingestionJobId: req.params.id }));
    const j = r.ingestionJob;
    const s = j.statistics || {};
    if (["COMPLETE", "FAILED", "STOPPED"].includes(j.status) && activeJobId === j.ingestionJobId) activeJobId = null;
    res.json({
      status: j.status,
      added: (s.numberOfNewDocumentsIndexed || 0) + (s.numberOfModifiedDocumentsIndexed || 0),
      failed: s.numberOfDocumentsFailed || 0,
      reasons: j.failureReasons || [],
      seconds: j.updatedAt && j.startedAt ? Math.round((j.updatedAt - j.startedAt) / 1000) : null,
    });
  } catch (e) {
    res.status(500).json({ error: `${e.name}: ${e.message}` });
  }
});

app.listen(3000, "127.0.0.1", () =>
  console.log(`Placement Buddy on http://localhost:3000  |  Filter: ${filterLabel}`)
);
