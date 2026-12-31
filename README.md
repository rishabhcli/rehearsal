# Rehearsal

Pre-launch tests for Klaviyo flows. Rehearsal reads every flow in an account, plays thousands of invented customers through all of them at once, and shows you the one who gets the wrong message.

Try it in the browser: https://rehearsal-klaviyo.pages.dev (a made-up tea shop is loaded, no account needed)

![A customer starts a checkout, gets a reminder, buys one minute later, and is still offered free shipping on the cart the next day. The order thank-you is skipped.](docs/finding.jpg)

## Problem statement

Klaviyo can preview one trigger for one profile. It cannot answer the question a marketer has before pressing Live: is there any customer, doing things in any order, who gets something they should not?

The mistakes that matter happen between steps and between flows:

- A split checks for an order after 4 hours. The customer buys at 4 hours and 1 minute. The next email in the flow still goes out.
- That cart reminder starts the Smart Sending timer, so the order thank-you, in a different flow, is skipped. The customer paid and heard nothing except an offer on a cart they no longer have.
- A win-back flow starts on Placed Order and is filtered to people with zero orders over all time. The order that starts it counts, so nobody ever gets in, and nothing reports an error.

Each flow looks right by itself. Today you find these when a customer writes in.

## Solution overview

1. **Pull.** `rehearsal pull` saves every flow definition, metric name and list name. It never asks Klaviyo for a profile or an event.
2. **Search.** Rehearsal works out what is worth varying from the account itself: the metrics that start or steer flows, the values its filters compare against, and the moments just before, at and after each delay ends. It invents customers from those pieces and runs each one through every flow on a virtual clock.
3. **Shrink.** When a customer breaks a rule, Rehearsal removes everything that does not matter. What is left is usually two events and a gap.
4. **Fix.** It proposes a change to the flow, searches again with that change in place, using customers the problem was not found on, and only then says the change works. `rehearsal fix --push` saves the corrected flows to Klaviyo as new drafts. It never edits a live flow.

Rules are suggested from the flows (cart flows go quiet after an order, a buyer gets the order email, no more than 3 emails in 24 hours, every message can reach somebody) and live in a JSON file you can edit.

```
FAIL  Abandoned checkout goes quiet after Placed Order
      "Your cart, plus free shipping" went out 24 hours after Placed Order. Found after 23 customers, cut to 2 events.
      start        Started Checkout
      +4h          sent       "You left something behind"
      +4h 1m       Placed Order
      +4h 1m       skipped    "Thank you for your order"  (Smart Sending: another email went out less than 16 hours ago)
      +1d 4h       sent       "Your cart, plus free shipping"
```

## Does the simulator match Klaviyo?

A test tool that guesses is worse than none, so this is checked in two ways.

**Against the documentation.** `test/docs.test.ts` turns worked examples from Klaviyo's help centre into tests, each with its article number: persons A and B and the 3 PM delay, John and the Monday/Wednesday/Friday delay, the Smart Sending tables, profile filters that are checked before every action, splits that are decided once.

**Against Klaviyo itself.** `conformance/run.ts` creates small flows in a test account through the Flows API, sets them live, sends events through the Events API, and compares what happened to real profiles with what the simulator predicted from the same definition.

<!-- conformance -->

The profiles have an external id and no address, and the steps set a profile property instead of sending, so nobody can be messaged. Smart Sending is therefore covered by the documentation tests only.

## Architecture and design decisions

| File | Job |
|-|-|
| `src/simulate.ts` | The virtual clock. One queue for all flows, with shared history, consent and Smart Sending timers |
| `src/filters.ts` | Klaviyo's condition groups: metrics, properties, lists, consent |
| `src/time.ts` | Delays, times of day, weekdays and time zones |
| `src/search.ts` | Inventing customers, and shrinking a failing one |
| `src/rules.ts`, `src/fix.ts` | What must hold, and changes that make it hold |
| `src/klaviyo.ts` | API client: pinned revision, paging, rate limits |
| `web/` | The browser version: the same engine in a worker |

- **All flows run together.** Smart Sending and "has not been emailed" are shared across an account, so simulating one flow at a time would miss the collisions.
- **Boundaries over randomness.** Bugs sit at the edge of a delay, so gaps between events are drawn from the account's own delays, one minute and one hour either side.
- **Same seed, same result.** A finding can be replayed, and every one is replayed from scratch before it is shown.
- **Unknowns are named.** A condition Rehearsal cannot evaluate, such as predicted churn, is assumed true and listed in the report.
- **Writes are never retried after a server error.** Create Flow can answer 504 and still create the flow, so a retry could make two.
- **No runtime dependencies.** Node runs the TypeScript directly.

"Held" means no invented customer broke the rule. That is strong evidence and not a proof.

## Klaviyo API usage

| Endpoint | Used for |
|-|-|
| `GET /api/flows`, `GET /api/flows/{id}?additional-fields[flow]=definition` | Reading every flow |
| `GET /api/accounts`, `/metrics`, `/lists`, `/segments` | Time zone and names |
| `POST /api/flows` | Saving corrected flows as drafts, and creating the conformance flows |
| `PATCH`, `DELETE /api/flows/{id}` | Setting conformance flows live, then removing them |
| `POST /api/events`, `GET /api/profiles` | Running the conformance scenarios and reading what happened |
| `POST /api/templates` | Loading the sample store into a test account |

All calls use revision `2026-10-15`.

## Setup

Needs Node 22.18 or newer.

```bash
git clone https://github.com/rishabhcli/rehearsal
cd rehearsal
npm install
npm run check                                              # types, tests, web build
node src/cli.ts test --account fixtures/store.json         # the sample store, no key needed
```

With your own account, put a private key in `.env` as `KLAVIYO_API_KEY=...`. It needs read access to accounts, flows, lists, metrics and segments, and write access to flows only for `fix --push`.

```bash
node --env-file=.env src/cli.ts pull
node src/cli.ts test             # live flows; add --drafts to test flows before launch
node src/cli.ts fix              # add --push (with --env-file=.env) to save drafts
```

`test` exits with 1 when something is broken, so it can run on a schedule or in CI. To see your account in the browser version, open `.rehearsal/account.json` there. The file is read in the tab and the page is not allowed to make network requests.

## Testing and error handling

`npm test` runs the documentation examples, the search and shrinking, the fixes, and the API client against canned responses (rate limits, paging, a 504 on a write, Klaviyo's error details).

## What it does not cover yet

- Date, price drop and low inventory triggers are read but not started.
- Campaigns are not simulated, so an email sent as a campaign does not start a Smart Sending timer here.
- Smart Sending windows are not in the API. Rehearsal assumes the defaults (16 hours for email, 24 for text and push); change `smartSending` in the snapshot if yours differ.
- SMS quiet hours, A/B tests and code actions are passed through and named in the report.

## How AI was used

I used an AI coding assistant (Claude) to write most of the code, tests and documentation in this repository, working from Klaviyo's public documentation. The product itself contains no AI: the search is seeded and gives the same answer every time.

## Third-party material

TypeScript and esbuild (development only). The rules for how flows behave come from Klaviyo's help centre and developer documentation. The tea shop is invented.

MIT licence.
