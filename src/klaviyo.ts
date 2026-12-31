import type { Account, Flow, FlowDefinition, Status } from './types.ts';

const BASE = 'https://a.klaviyo.com/api';
export const REVISION = '2026-10-15';

type Resource = { type: string; id: string; attributes: Record<string, unknown> };
type Page = { data: Resource[]; links?: { next?: string | null } };

export class KlaviyoError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) { super(`Klaviyo answered ${status}: ${detail}`); this.status = status; }
}

/** A thin client: one key, one revision, retries on rate limits. `send` is injectable so tests run without a network. */
export class Klaviyo {
  readonly #key: string;
  readonly #send: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  constructor(key: string, send: typeof fetch = fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
    this.#key = key; this.#send = send; this.#sleep = sleep;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.#send(path.startsWith('http') ? path : BASE + path, {
        method,
        headers: {
          authorization: `Klaviyo-API-Key ${this.#key}`, revision: REVISION, accept: 'application/vnd.api+json',
          ...(body ? { 'content-type': 'application/vnd.api+json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // Reads can always be repeated. A write is repeated only when Klaviyo refused it outright (429), never after a 5xx.
      if ((res.status === 429 || (res.status >= 500 && method === 'GET')) && attempt < 5) {
        await this.#sleep(Number(res.headers.get('retry-after') ?? 2 ** attempt) * 1000);
        continue;
      }
      const text = await res.text();
      if (!res.ok) {
        let detail = text.slice(0, 200);
        try { detail = (JSON.parse(text) as { errors: { detail: string; source?: { pointer?: string } }[] }).errors.map((e) => `${e.detail}${e.source?.pointer ? ` (${e.source.pointer})` : ''}`).join('; '); } catch { /* keep the raw text */ }
        throw new KlaviyoError(res.status, detail);
      }
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  async list(path: string): Promise<Resource[]> {
    const out: Resource[] = [];
    for (let next: string | null | undefined = path; next;) {
      const page: Page = await this.request('GET', next);
      out.push(...page.data);
      next = page.links?.next;
    }
    return out;
  }

  async flow(id: string): Promise<Flow> {
    const { data } = await this.request<{ data: Resource }>('GET', `/flows/${id}?additional-fields[flow]=definition`);
    return toFlow(data);
  }

  async createFlow(name: string, definition: unknown): Promise<Flow> {
    const { data } = await this.request<{ data: Resource }>('POST', '/flows', { data: { type: 'flow', attributes: { name, definition } } });
    return toFlow(data);
  }

  setFlowStatus(id: string, status: Status): Promise<unknown> {
    return this.request('PATCH', `/flows/${id}`, { data: { type: 'flow', id, attributes: { status } } });
  }

  /** Profiles are named by external_id only: with no address there is nobody a live flow could message by accident. */
  track(metric: string, externalId: string, more: { properties?: Record<string, unknown>; time?: Date; profile?: Record<string, unknown> } = {}): Promise<unknown> {
    const { $value, ...properties } = more.properties ?? {};
    return this.request('POST', '/events', { data: { type: 'event', attributes: {
      properties, ...(typeof $value === 'number' ? { value: $value } : {}), ...(more.time ? { time: more.time.toISOString() } : {}),
      metric: { data: { type: 'metric', attributes: { name: metric } } },
      profile: { data: { type: 'profile', attributes: { external_id: externalId, ...(more.profile ? { properties: more.profile } : {}) } } },
    } } });
  }

  /** Reads configuration only: no profile, event or recipient is ever fetched. */
  async pull(now = new Date()): Promise<Account> {
    const [about, metrics, lists, segments, flows] = await Promise.all([
      this.list('/accounts'), this.list('/metrics'), this.list('/lists'), this.list('/segments'),
      this.list('/flows?filter=equals(archived,false)'),
    ]);
    const names = (rows: Resource[]) => Object.fromEntries(rows.map((r) => [r.id, String(r.attributes.name)]));
    const full: Flow[] = [];
    for (const f of flows) full.push(await this.flow(f.id));
    const info = about[0]?.attributes as { timezone?: string; contact_information?: { organization_name?: string } } | undefined;
    return {
      name: info?.contact_information?.organization_name ?? 'Klaviyo account', timezone: info?.timezone ?? 'UTC', pulledAt: now.toISOString(),
      smartSending: { email: 16, sms: 24, push: 24 }, metrics: names(metrics), lists: names(lists), segments: names(segments), flows: full,
    };
  }
}

function toFlow(r: Resource): Flow {
  const a = r.attributes as { name: string; status: Status; definition: FlowDefinition };
  return { id: r.id, name: a.name, status: a.status, definition: a.definition };
}

/** Turns a definition read from Klaviyo into one that can be sent to Create Flow: ids become temporary ids. Pass a status to put every step in it. */
export function forCreate(definition: FlowDefinition, status?: Status): unknown {
  return { ...definition, actions: definition.actions.map(({ id, ...a }) => {
    const data = a.data && { ...a.data, ...(status && 'status' in a.data ? { status } : {}) };
    if (data?.message) {
      const { id: _, ...message } = data.message;
      data.message = message;
    }
    return { temporary_id: id, ...a, ...(data ? { data } : {}) };
  }) };
}
