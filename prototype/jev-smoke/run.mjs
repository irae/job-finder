// PROTOTYPE, throwaway. Question: can one System One call judge several Job Pages
// (hireable remotely from the country in the Profile, sponsorship likely, profile match)
// and what do tokens, latency, and cost look like?
//
// Profile and captured Source fixtures are read from the main checkout and never written here.
// Output goes to prototype/jev-smoke/out/ (gitignored).

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, "out");
const model = "jev-1.14.0";
const pricePerMillion = 0.042;

const publicJobs = [
  {
    id: "fictiv",
    url: "https://boards-api.greenhouse.io/v1/boards/fictiv/jobs/8937286002",
  },
  {
    id: "affirm-poland",
    url: "https://boards-api.greenhouse.io/v1/boards/affirm/jobs/8202545003",
  },
  {
    id: "prolific-uk",
    url: "https://boards-api.greenhouse.io/v1/boards/prolific/jobs/5014960101",
  },
];

function mainCheckout() {
  const text = execSync("git worktree list --porcelain", { encoding: "utf8" });
  const line = text.split("\n").find((l) => l.startsWith("worktree "));
  return line.slice("worktree ".length);
}

function walk(dir, hit, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, hit, acc);
    else if (hit(entry.name)) acc.push(full);
  }
  return acc;
}

function loadKey(envPath) {
  const text = readFileSync(envPath, "utf8");
  const line = text.split("\n").find((l) => l.startsWith("TYPESAFE_API_KEY="));
  if (!line) throw new Error("TYPESAFE_API_KEY missing from .env");
  let value = line.slice("TYPESAFE_API_KEY=".length).trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  if (!value) throw new Error("TYPESAFE_API_KEY empty");
  return value;
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function capturedJob(main) {
  const file = walk(path.join(main, "private-sources"), (name) => name === "05-job-detail.json")[0];
  if (!file) throw new Error("no captured job detail under private-sources");
  const data = JSON.parse(readFileSync(file, "utf8"));
  const job = data.structuredContent.jobs[0].job;
  return {
    id: "captured-detail",
    title: job.title,
    company: job.company,
    locations: job.locations ?? [],
    url: job.url,
    page: job.description,
    source: "captured fixture",
  };
}

function profile(main) {
  const resume = walk(path.join(main, "private-sources"), (name) => name.endsWith("resume.md"))[0];
  if (!resume) throw new Error("no resume under private-sources");
  const text = readFileSync(resume, "utf8");
  const jsons = walk(path.join(main, "private-sources"), (name) => name.endsWith(".json"));
  let location = "";
  for (const file of jsons) {
    let data;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const record = Array.isArray(data) ? data[0]?.profile : data?.profile;
    if (record?.location && record?.summary) {
      location = record.location;
      break;
    }
  }
  if (!location) throw new Error("profile location not found");
  return { location, text };
}

async function greenhouse(spec) {
  const started = Date.now();
  const response = await fetch(spec.url, { signal: AbortSignal.timeout(30000) });
  const data = await response.json();
  if (!response.ok) throw new Error(`fetch ${spec.id} ${response.status}`);
  return {
    id: spec.id,
    title: data.title,
    company: data.company_name ?? spec.id,
    locations: [data.location?.name].filter(Boolean),
    url: data.absolute_url ?? spec.url,
    page: htmlToText(data.content ?? ""),
    source: "public posting",
    fetchMs: Date.now() - started,
  };
}

function questionsFor(index) {
  const page = `\`jobs[${index}].page\``;
  const id = `jobs[${index}]`;
  return {
    [`j${index}_hire_remote`]: {
      type: "noul",
      instructions: `Can a person living in the country named in \`profile.location\` be hired for this role remotely, without moving? Judge only ${page}. A remote tag, a country list, or a timezone is evidence, not eligibility. Remote-only inside some other country is no.`,
      criteria: {
        true: "The posting hires remotely from the person's country, or is unrestricted worldwide remote.",
        false: "Hiring is limited to other countries, or remote only inside another country, or the page does not support hiring them from home.",
      },
    },
    [`j${index}_visa`]: {
      type: "noul",
      instructions: `Is visa sponsorship likely for this role, based on ${page}?`,
      criteria: {
        true: "The page offers visa sponsorship or says it will sponsor a work visa.",
        false: "The page requires existing work authorization, says it will not sponsor, or never mentions sponsorship.",
      },
    },
    [`j${index}_profile_match`]: {
      type: "noul",
      instructions: `Does \`profile.text\` match the job description in ${page} well enough that this person could do the role?`,
      criteria: {
        true: "The person's skills and seniority cover what the description asks for.",
        false: "The description asks for a different craft, seniority, or domain than the profile shows.",
      },
    },
    [`j${index}_skills`]: {
      type: "noul",
      instructions: `Do the skills in \`profile.text\` cover the skills required by ${page}?`,
      criteria: {
        true: "Most required skills appear in the profile.",
        false: "Required skills are largely absent from the profile.",
      },
    },
    [`j${index}_seniority`]: {
      type: "noul",
      instructions: `Is the seniority asked for in ${page} in range for the person in \`profile.text\`?`,
      criteria: {
        true: "The asked seniority is at or near the person's recent level.",
        false: "The role is clearly junior to them, or clearly beyond their level.",
      },
    },
    [`j${index}_names_country`]: {
      type: "noul",
      instructions: `Does ${page} name the person's country, from \`profile.location\`, as a place this role hires?`,
      criteria: {
        true: "The page names that country as a hiring location.",
        false: "The page does not name that country.",
      },
    },
    [`j${index}_fit`]: {
      type: "score",
      instructions: `How well does \`profile.text\` fit the role described in ${page}? One dimension: skill and seniority overlap. Ignore location.`,
      criteria: [
        "No meaningful overlap in craft or skills.",
        "Adjacent craft, but the required skills or seniority do not match.",
        "Some required skills match, with clear gaps.",
        "Most required skills match and seniority is close.",
        "Strong match on the skills the page asks for and on seniority.",
      ],
    },
  };
}

function band(p) {
  if (p >= 0.7) return "yes";
  if (p <= 0.3) return "no";
  return "uncertain";
}

function fmt(n) {
  return Number(n).toFixed(3);
}

function render(report) {
  const lines = [];
  lines.push("# JEV smoke, batch 1");
  lines.push("");
  lines.push("Throwaway prototype. One call, several Jobs, several questions each. Profile was read from the main checkout and is not in this file.");
  lines.push("");
  lines.push("## Log");
  lines.push("");
  for (const line of report.log) lines.push(`- ${line}`);
  lines.push("");
  lines.push("## Jobs");
  lines.push("");
  lines.push("| id | company | title | locations | page chars | source |");
  lines.push("| --- | --- | --- | --- | ---: | --- |");
  for (const job of report.jobs) {
    lines.push(`| ${job.id} | ${job.company} | ${job.title} | ${(job.locations || []).join(", ")} | ${job.pageChars} | ${job.source} |`);
  }
  lines.push("");
  lines.push("## Answers");
  lines.push("");
  lines.push("Noul band: yes ≥ 0.7, no ≤ 0.3, otherwise uncertain. Score levels are 0–4.");
  lines.push("");
  lines.push("| job | question | value | band | confidence |");
  lines.push("| --- | --- | ---: | --- | ---: |");
  for (const row of report.rows) {
    lines.push(`| ${row.job} | ${row.question} | ${row.value} | ${row.band} | ${row.confidence} |`);
  }
  lines.push("");
  lines.push("## Call");
  lines.push("");
  lines.push(`- model requested: \`${report.requestedModel}\``);
  lines.push(`- model answered: \`${report.answeredModel}\``);
  lines.push(`- jobs: ${report.jobs.length}`);
  lines.push(`- questions: ${report.questionCount}`);
  lines.push(`- latency: ${report.latencyMs} ms`);
  lines.push(`- input tokens: ${report.usage.input_tokens}`);
  lines.push(`- output tokens: ${report.usage.output_tokens}`);
  lines.push(`- cost: $${report.cost.toFixed(6)} at $${pricePerMillion} / million input tokens (output free)`);
  lines.push(`- rate-limit headers: ${report.rateLimit || "none"}`);
  lines.push("");
  return lines.join("\n");
}

const log = [];
function note(message) {
  const line = `${new Date().toISOString()} ${message}`;
  log.push(line);
  console.log(line);
}

const main = mainCheckout();
const key = loadKey(path.join(main, ".env"));
note(`key loaded (${key.length} chars), not printed`);

const person = profile(main);
note(`profile location chars ${person.location.length}, text chars ${person.text.length}`);

const jobs = [capturedJob(main)];
for (const spec of publicJobs) {
  const job = await greenhouse(spec);
  note(`fetched ${job.id} ${job.fetchMs} ms, page chars ${job.page.length}`);
  jobs.push(job);
}

const questions = Object.assign({}, ...jobs.map((_, i) => questionsFor(i)));
const state = {
  profile: { location: person.location, text: person.text },
  jobs: jobs.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company,
    locations: job.locations,
    url: job.url,
    page: job.page,
  })),
};

note(`calling ${model} with ${jobs.length} jobs and ${Object.keys(questions).length} questions`);
const started = Date.now();
const response = await fetch("https://api.typesafe.ai/v1/systemone", {
  method: "POST",
  headers: {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ model, state, questions }),
  signal: AbortSignal.timeout(180000),
});
const latencyMs = Date.now() - started;
const rawText = await response.text();
const rateNames = [...response.headers.keys()].filter((name) => /rate|retry/i.test(name));
const rateLimit = rateNames.map((name) => `${name}=${response.headers.get(name)}`).join(", ");
note(`http ${response.status} in ${latencyMs} ms`);
if (!response.ok) {
  note(`error body chars ${rawText.length}`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "batch-1-error.txt"), `status ${response.status}\n${rawText}`);
  process.exit(1);
}

const body = JSON.parse(rawText);
const rows = [];
for (let i = 0; i < jobs.length; i++) {
  for (const [suffix, label] of [
    ["hire_remote", "hire remote from home country"],
    ["visa", "visa sponsorship likely"],
    ["profile_match", "profile matches description"],
    ["skills", "skills cover the description"],
    ["seniority", "seniority in range"],
    ["names_country", "page names home country"],
    ["fit", "profile fit"],
  ]) {
    const answer = body.answers[`j${i}_${suffix}`];
    if (!answer) continue;
    if (answer.type === "noul") {
      rows.push({
        job: jobs[i].id,
        question: label,
        value: fmt(answer.noul),
        band: band(answer.noul),
        confidence: "",
      });
    } else {
      rows.push({
        job: jobs[i].id,
        question: label,
        value: fmt(answer.score),
        band: `p=${Object.entries(answer.probabilities).map(([k, v]) => `${k}:${fmt(v)}`).join(" ")}`,
        confidence: fmt(answer.confidence),
      });
    }
  }
}

const usage = body.usage ?? {};
const cost = ((usage.input_tokens ?? 0) / 1_000_000) * pricePerMillion;
const report = {
  log,
  jobs: jobs.map((job) => ({
    id: job.id,
    company: job.company,
    title: job.title,
    locations: job.locations,
    pageChars: job.page.length,
    source: job.source,
  })),
  rows,
  requestedModel: model,
  answeredModel: body.model,
  questionCount: Object.keys(questions).length,
  latencyMs,
  usage,
  cost,
  rateLimit,
};
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, "batch-1.md"), render(report));
writeFileSync(path.join(outDir, "batch-1-response.json"), JSON.stringify(body, null, 2));
note(`wrote ${path.join(outDir, "batch-1.md")}`);
note(`cost $${cost.toFixed(6)} input_tokens ${usage.input_tokens}`);
