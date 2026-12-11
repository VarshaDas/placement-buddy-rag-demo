# Placement Buddy: your first RAG app

Ask a question like *"What is the CGPA cutoff for VoltCore?"* and get an answer **with the source documents it came from**.

This is a small search app on top of **Amazon Bedrock Knowledge Bases**. It shows how **RAG** (Retrieval-Augmented Generation) works: the AI does not guess from memory. It first *looks up* your documents, then answers from what it found.

📖 **New to RAG?** The [companion guide](https://gist.github.com/VarshaDas/c8c4c6e68fd3c3caedf2a3e528d11fba) has the cheat sheet, key terms, FAQs, videos and project ideas for this session. Read it alongside this README.

All the data here is **made up** (fake companies, fake cutoffs). Nothing is real.

---

## What you will learn

1. How documents go from a file to a searchable Knowledge Base.
2. How a **metadata filter** changes the answer by changing **one line of code**.
3. How to upload a changed document and watch the answer update.

Open the **Architecture** tab in the app to see the whole flow as a clickable diagram.

---

## What you need

- **Node.js 22 or newer** ([nodejs.org](https://nodejs.org)). Check with `node -v`.
- An **AWS account** you can experiment in, with the **AWS CLI** installed and signed in.
- About 30 minutes.

> **Cost warning.** A Knowledge Base uses a vector store that can cost money while it exists. Check the AWS pricing page first, and **delete your Knowledge Base and bucket when you finish**.

---

## Step 1: Get the code

```bash
git clone <this-repo-url>
cd placement-buddy-rag-demo
npm install
```

## Step 2: Create your own Knowledge Base (AWS Console)

This repo does not include anyone's Knowledge Base. You make your own.

1. **Create an S3 bucket.** Pick a Region (for example `ap-south-1`) and a unique name.
2. **Upload the sample files.** Upload **everything inside the `sample-data/` folder**, including the `.metadata.json` files. Each document has a partner file, such as `voltcore_embedded_2026.md.metadata.json`, that holds its tags (branch, company type, round). The names must match exactly.
3. **Create the Knowledge Base.** Open **Amazon Bedrock → Knowledge bases → Create**. Choose your bucket as the data source and let Bedrock create the vector store for you.
4. **Sync it.** Open your Knowledge Base, select the data source, click **Sync**, and wait until it finishes.
5. **Note three values:** the **Knowledge Base ID**, the **Data source ID**, and your **bucket name**.

## Step 3: Tell the app about your Knowledge Base

In **`config.js`**, replace the placeholder with your Knowledge Base ID, and set your Region:

```js
export const KB_ID  = "YOUR_KB_ID";
export const REGION = "ap-south-1";
export const BRANCH = null;
```

At the top of **`server.js`**, replace the other two placeholders:

```js
const DATA_SOURCE_ID = "YOUR_DATA_SOURCE_ID";
const BUCKET = "YOUR_BUCKET_NAME";
```

> Never commit your own IDs, keys or passwords to a public repo.

## Step 4: Sign in to AWS and start the app

```bash
aws login
npm start
```

If you use a named profile, run `export AWS_PROFILE=<your-profile>` first. Open **http://localhost:3000**.

Your AWS login stays on your computer. The browser never sees it.

---

## Try it: 3 mini experiments

### Experiment 1: Ask a question

Type: **What is the CGPA cutoff for VoltCore?**

You should see the answer (7.0), and under it the **Sources** card showing the file it came from. Open **Agent steps** to see how the AI broke your question into searches.

### Experiment 2: Change one line, change the answer

Ask: **What technical topics should I prepare for placements?**

With no filter you get topics for every branch. Now open `config.js` and change one line:

```js
export const BRANCH = "ECE";   // was: null
```

Save the file. The app restarts by itself. Refresh the page. The top bar now says **Filter: branch = ECE**. Ask the same question again. Now you only get ECE topics (plus documents tagged `ALL`).

Try `"Mechanical"` and `"CSE"` too. Set it back to `null` to remove the filter.

**Why this works:** every document has a `branch` tag. The filter tells the Knowledge Base to search only documents with that tag. The AI never sees the others.

### Experiment 3: Update a document

1. Open **Add a document**.
2. Choose `demo-files/edited/voltcore_embedded_2026.md`. It is the VoltCore file with the cutoff changed from 7.0 to 7.5.
3. Pick the branch **ECE** and click **Upload & Sync**.
4. Wait for **Done**. This takes about 2 to 3 minutes. Asking is paused while the sync runs.
5. Ask **What is the CGPA cutoff for VoltCore?** again. The answer is now 7.5.

To go back to 7.0, upload `sample-data/voltcore_embedded_2026.md` the same way.

> The file name must stay the same. Uploading a file with the same name replaces the old version.

---

## Questions to try

The wording of answers changes from run to run. Check the facts and the cited file.

| Question | What you should see |
|---|---|
| What is the CGPA cutoff for VoltCore? | 7.0 (or 7.5 after Experiment 3), from the VoltCore file |
| Which companies hire Mechanical students? | Geartrix Motors, cutoff 6.5 |
| What are the rounds for NimbusTech? | Online test, two technical interviews, HR |
| How many offers can I accept? | One-offer policy, with an exception for dream companies |
| Which company allows students with a backlog? | QuantaServe (at most 1). NimbusTech allows none |
| What happens if I miss a registered drive? | A ban from the next two drives |
| What is the cutoff for Zentrix Labs? | "No information". This company is not in the data |

The last row matters: a good RAG app says it does not know instead of making something up.

---

## How it works

```
Upload PDF → S3 bucket → Sync → Knowledge Base (chunk + embed + store) → This app asks
```

- **S3 bucket:** where your documents live.
- **Sync:** tells Bedrock to read new or changed files.
- **Chunk + embed + store:** Bedrock cuts each document into small pieces, turns them into numbers that capture their meaning, and stores them.
- **This app asks:** your question is turned into numbers too, the closest pieces are found, and the AI writes an answer from them.

In this demo, the app starts the sync for you right after an upload. In a real product, a new file landing in S3 would start the sync automatically.

## Project files

| File | What it does |
|---|---|
| `config.js` | The only file you edit during experiments |
| `server.js` | Talks to AWS (search, upload, sync) |
| `public/index.html` | The page you see |
| `public/architecture.html` | The Architecture tab |
| `sample-data/` | Fake documents to upload to your bucket |
| `demo-files/edited/` | The changed VoltCore file for Experiment 3 |

---

## Troubleshooting

| What you see | What to do |
|---|---|
| `Setup needed: replace the placeholder...` | Do Step 3. A value still starts with `YOUR_`. |
| `credentials` or `session has expired` | Run `aws login` again, then restart `npm start`. |
| `AccessDeniedException` | Your AWS user needs permission to use the Knowledge Base and bucket (see below). |
| Answers do not change after an upload | Wait for **Done**, then ask again. |
| Filter shows but sources do not change | Check the `.metadata.json` file in S3 has the right `branch`, then sync again. |
| "Sync in progress" | Wait. Only one sync runs at a time. |

### Permissions your AWS user needs

- `s3:PutObject` on your bucket
- `bedrock:StartIngestionJob` and `bedrock:GetIngestionJob` on your Knowledge Base
- Permission to query the Knowledge Base and use its model (`bedrock:Retrieve` and model access). Check the Bedrock docs for the current action names.

Use the **least permissions** that work. This app never deletes anything.

## Clean up

To avoid charges, delete your **Knowledge Base**, its **vector store**, and your **S3 bucket** from the AWS Console when you are done.
