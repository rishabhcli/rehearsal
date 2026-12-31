/**
 * The parts of a Klaviyo flow definition Rehearsal understands, named as they come back from
 * GET /api/flows/{id}?additional-fields[flow]=definition (revision 2026-10-15).
 */

export type Filter = { type: string; operator: string; [key: string]: unknown };
export type Condition = { type: string; [key: string]: unknown };
/** Groups are joined with AND, the conditions inside a group with OR. */
export type FilterSet = { condition_groups: { conditions: Condition[] }[] };

export type Trigger =
  | { type: 'metric'; id: string | null; trigger_filter?: FilterSet | null }
  | { type: 'list' | 'segment'; id: string | null }
  | { type: 'date' | 'price-drop' | 'low-inventory'; [key: string]: unknown };

export type Status = 'draft' | 'manual' | 'live' | 'disabled';

export type Message = {
  id?: string;
  name?: string;
  subject_line?: string;
  body?: string;
  smart_sending_enabled?: boolean;
  transactional?: boolean;
  additional_filters?: FilterSet | null;
  [key: string]: unknown;
};

export type ProfileOperation = {
  operator: 'create' | 'update' | 'delete';
  property_key: string;
  property_type?: string;
  property_value?: unknown;
  property_operation?: 'add' | 'remove' | null;
};

export type Action = {
  id: string;
  type: string;
  links?: { next?: string | null; next_if_true?: string | null; next_if_false?: string | null } | null;
  data?: {
    status?: Status;
    message?: Message;
    unit?: 'minutes' | 'hours' | 'days';
    value?: number;
    secondary_value?: number | null;
    timezone?: string;
    delay_until_time?: string | null;
    delay_until_weekdays?: string[] | null;
    profile_filter?: FilterSet | null;
    trigger_filter?: FilterSet | null;
    profile_operations?: ProfileOperation[];
    branches?: { branch_id: string; order?: number; is_else?: boolean; branch_filter?: FilterSet | null; links?: { next?: string | null } }[];
    list_id?: string;
    on_execution?: boolean;
    [key: string]: unknown;
  };
};

export type FlowDefinition = {
  triggers: Trigger[];
  profile_filter?: FilterSet | null;
  actions: Action[];
  entry_action_id: string | null;
  /** `alltime` means "enter once"; a duration of 0 means re-entry is always allowed. */
  reentry_criteria?: { duration: number; unit: string } | null;
};

export type Flow = { id: string; name: string; status: Status; definition: FlowDefinition };

/** Everything `rehearsal pull` saves. Holds configuration only, never customer data. */
export type Account = {
  name: string;
  timezone: string;
  pulledAt: string;
  smartSending: { email: number; sms: number; push: number };
  metrics: Record<string, string>;
  lists: Record<string, string>;
  segments: Record<string, string>;
  flows: Flow[];
};

export type Channel = 'email' | 'sms' | 'push' | 'whatsapp';

export type CustomerEvent =
  | { at: number; kind: 'metric'; metric: string; properties?: Record<string, unknown> }
  | { at: number; kind: 'join'; list: string }
  | { at: number; kind: 'leave'; list: string }
  | { at: number; kind: 'set'; property: string; value: unknown };

/** One made-up customer: who they are, and what they do minute by minute. Times are epoch ms. */
export type Customer = {
  timezone?: string;
  properties?: Record<string, unknown>;
  consent?: Partial<Record<Channel, boolean>>;
  lists?: string[];
  events: CustomerEvent[];
};

export type Outcome =
  | 'entered' | 'refused' | 'waiting' | 'sent' | 'skipped' | 'branched' | 'updated' | 'other' | 'finished';

export type Step = {
  at: number;
  flow: string;
  run: number;
  action: string | null;
  outcome: Outcome;
  channel?: Channel;
  message?: string;
  /** Plain-language reason, for people reading the trace. */
  why: string;
  /** Set when Rehearsal had to assume something Klaviyo knows and we do not. */
  assumed?: string;
};
