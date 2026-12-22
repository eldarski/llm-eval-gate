import { readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

/** Creates the report comment on the pull request, or updates it. Does nothing outside a pull request. */
export async function comment(body: string, configPath: string, token: string, env: Env): Promise<void> {
  const pull = env.GITHUB_EVENT_PATH && JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request?.number;
  if (!pull) return;

  const comments = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/issues/${pull}/comments`;
  const marker = `<!-- llm-eval-gate ${configPath} -->`;
  const call = async (url: string, method = 'GET', payload?: unknown) => {
    const response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
      ...(payload !== undefined && { body: JSON.stringify(payload) }),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${url}`);
    return response.json();
  };

  let existing: { id: number } | undefined;
  for (let page = 1; !existing; page++) {
    const batch = (await call(`${comments}?per_page=100&page=${page}`)) as { id: number; body?: string }[];
    existing = batch.find(c => c.body?.startsWith(marker));
    if (batch.length < 100) break;
  }
  const payload = { body: `${marker}\n${body}` };
  if (existing) await call(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/issues/comments/${existing.id}`, 'PATCH', payload);
  else await call(comments, 'POST', payload);
}
