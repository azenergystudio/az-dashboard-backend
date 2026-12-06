#!/usr/bin/env node
/**
 * AI set-up check — run from the backend folder after installing the model server.
 *
 *   node scripts/ai-check.mjs                              (model server only)
 *   node scripts/ai-check.mjs <email> <password> [apiUrl]  (also the running backend)
 *
 * Reads AI_BASE_URL / AI_MODEL / AI_API_KEY from .env (or the environment) and checks:
 *   1. the model server answers and the model is downloaded;
 *   2. a plain answer works (and how long it takes);
 *   3. the model calls a tool correctly (needed for chat questions about data);
 *   4. with a login: the backend sees the model (/ai/status) and answers one real
 *      question about the first building (/ai/chat).
 * Nothing is changed. Exit code 1 when a required step fails.
 */
import { readFileSync, existsSync } from 'node:fs';

function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv('.env');

const base = (process.env.AI_BASE_URL ?? '').trim().replace(/\/+$/, '');
const model = process.env.AI_MODEL || 'qwen3:8b';
const key = process.env.AI_API_KEY;
const timeout = Number(process.env.AI_TIMEOUT_MS ?? 120000) || 120000;
const effort = (process.env.AI_REASONING_EFFORT ?? '').trim();
const extra = effort ? { reasoning_effort: effort } : {};
const [
  email,
  password,
  apiUrl = process.env.API_URL ??
    `http://localhost:${process.env.PORT ?? 3001}`,
] = process.argv.slice(2);

let failed = false;
const ok = (msg) => console.log(`  ✔ ${msg}`);
const bad = (msg) => {
  failed = true;
  console.log(`  ✘ ${msg}`);
};
const info = (msg) => console.log(`    ${msg}`);

async function post(url, body, headers = {}) {
  const started = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, ms: Date.now() - started };
}

const auth = key ? { Authorization: `Bearer ${key}` } : {};

console.log(
  `\nModel server: ${base || '(AI_BASE_URL not set)'}   model: ${model}\n`,
);
if (!base) {
  bad(
    'AI_BASE_URL is empty in .env — add AI_BASE_URL=http://localhost:11434/v1 (or the model server address).',
  );
  process.exit(1);
}

// 1. Server + model present
console.log('1. Model server');
try {
  const res = await fetch(`${base}/models`, {
    headers: auth,
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json();
  const ids = (data?.data ?? []).map((m) => m.id);
  ok(`server answers (${ids.length} model(s): ${ids.join(', ') || 'none'})`);
  if (ids.includes(model) || ids.includes(`${model}:latest`))
    ok(`${model} is downloaded`);
  else bad(`${model} is not downloaded — run: ollama pull ${model}`);
} catch (error) {
  bad(
    `no answer from ${base}/models (${error.message}). Is Ollama running? Is the address right?`,
  );
  process.exit(1);
}

// Context window (Ollama only): tool results need ≥ 16k tokens.
try {
  const root = base.replace(/\/v1$/, '');
  const ps = await fetch(`${root}/api/ps`, {
    signal: AbortSignal.timeout(5000),
  }).then((r) => r.json());
  const loaded = (ps?.models ?? []).find(
    (m) => m.name === model || m.model === model,
  );
  if (loaded?.context_length) {
    if (loaded.context_length >= 16000)
      ok(`context window ${loaded.context_length} tokens`);
    else
      bad(
        `context window is only ${loaded.context_length} tokens — set OLLAMA_CONTEXT_LENGTH=16384 and restart Ollama`,
      );
  }
} catch {
  /* not Ollama, or older version: skip */
}

// 2. Plain answer
console.log('\n2. Plain answer');
try {
  const r = await post(
    `${base}/chat/completions`,
    {
      model,
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      temperature: 0,
      stream: false,
      ...extra,
    },
    auth,
  );
  const text = r.data?.choices?.[0]?.message?.content ?? '';
  if (r.status === 200)
    ok(
      `answered in ${(r.ms / 1000).toFixed(1)} s: "${text
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .trim()
        .slice(0, 60)}"`,
    );
  else bad(`HTTP ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
  if (r.ms > 30000)
    info(
      'Slow (first call also loads the model). Run again; if still > 30 s the machine needs a GPU or a smaller model.',
    );
} catch (error) {
  bad(`failed: ${error.message}`);
}

// 3. Tool calling
console.log('\n3. Tool calling');
try {
  const tools = [
    {
      type: 'function',
      function: {
        name: 'get_statistics',
        description:
          'Energy and statistics of one device or equipment over a period.',
        parameters: {
          type: 'object',
          properties: {
            tag: { type: 'string' },
            from: { type: 'string', description: 'ISO date' },
            to: { type: 'string', description: 'ISO date' },
          },
          required: ['tag', 'from', 'to'],
        },
      },
    },
  ];
  const r = await post(
    `${base}/chat/completions`,
    {
      model,
      messages: [
        {
          role: 'system',
          content: 'Use the tools to get numbers. Never invent values.',
        },
        { role: 'user', content: 'How much energy did AHU-01 use in 2025?' },
      ],
      tools,
      tool_choice: 'auto',
      temperature: 0.2,
      stream: false,
      ...extra,
    },
    auth,
  );
  const call = r.data?.choices?.[0]?.message?.tool_calls?.[0];
  if (call?.function?.name === 'get_statistics') {
    ok(
      `model called get_statistics(${call.function.arguments}) in ${(r.ms / 1000).toFixed(1)} s`,
    );
  } else {
    bad(
      `model did not call the tool (HTTP ${r.status}). Use a model with tool support, e.g. qwen3:8b / qwen3:14b / gpt-oss:20b.`,
    );
    const said = r.data?.choices?.[0]?.message?.content ?? JSON.stringify(r.data).slice(0, 300);
    info(`model replied instead: ${String(said).replace(/\s+/g, ' ').slice(0, 300)}`);
  }
} catch (error) {
  bad(`failed: ${error.message}`);
}

// 4. Backend end-to-end
if (email && password) {
  console.log(`\n4. Backend ${apiUrl}`);
  try {
    const login = await post(`${apiUrl}/auth/login`, { email, password });
    const token = login.data?.accessToken;
    if (!token) throw new Error(`login failed (HTTP ${login.status})`);
    const h = { Authorization: `Bearer ${token}` };
    const status = await fetch(`${apiUrl}/ai/status`, { headers: h }).then(
      (r) => r.json(),
    );
    if (status?.enabled)
      ok(`backend sees the model: ${status.model} @ ${status.host}`);
    else
      bad(
        `backend: ${status?.reason ?? JSON.stringify(status)} — restart the backend after editing .env`,
      );

    const list = await fetch(`${apiUrl}/buildings?limit=1`, {
      headers: h,
    }).then((r) => r.json());
    const building = Array.isArray(list)
      ? list[0]
      : (list?.items ?? list?.data ?? [])[0];
    if (status?.enabled && building?.id) {
      const chat = await post(
        `${apiUrl}/ai/chat`,
        {
          buildingId: building.id,
          messages: [
            {
              role: 'user',
              content: 'Which 3 items use the most energy? Give kWh.',
            },
          ],
        },
        h,
      );
      if (chat.status === 200) {
        ok(
          `chat answered for "${building.name}" in ${(chat.ms / 1000).toFixed(1)} s`,
        );
        const answer =
          chat.data?.answer ??
          chat.data?.reply ??
          chat.data?.message ??
          chat.data;
        info(
          String(typeof answer === 'string' ? answer : JSON.stringify(answer))
            .slice(0, 600)
            .replace(/\n/g, '\n    '),
        );
      } else
        bad(
          `chat HTTP ${chat.status}: ${JSON.stringify(chat.data).slice(0, 200)}`,
        );
    }
  } catch (error) {
    bad(
      error.message === 'fetch failed'
        ? `no answer from ${apiUrl} — is the backend running (npm run start:dev)?`
        : error.message,
    );
  }
}

console.log(
  failed ? '\nSome checks failed — see ✘ above.\n' : '\nAll checks passed.\n',
);
process.exit(failed ? 1 : 0);
