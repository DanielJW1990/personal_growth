// ENTRYPOINT: weekly propose cycle.
// Bookkeeper loads ledger + market data → analyst proposes → guardrails validate
// → Telegram posts each accepted proposal with Approve/Modify/Reject. Approval
// and fills are handled later by handle-updates.js.

import { config } from './config.js';
import { loadLedger, saveLedger } from './ledger.js';
import { gatherState } from './state.js';
import { runAnalyst } from './analyst.js';
import { validateProposals } from './guardrails.js';
import { sendMessage, sendProposal, formatProposal } from './telegram.js';
import { isTransientNetworkError, classifyAccountError } from './net.js';

const OUTAGE_TEXT = {
  billing:
    'The Anthropic API has no credit left, so the screen cannot run. Top up at ' +
    'console.anthropic.com → Plans & Billing and it resumes by itself.',
  auth: 'The Anthropic API key is being rejected. Replace ANTHROPIC_API_KEY in the repo secrets.',
  permission:
    'The Anthropic API refused this key for the analyst model. Check the key’s permissions.',
};

/**
 * Record an account-level outage and say so in Telegram — but only when the
 * state changes. The scoreboard keeps running during an outage, so without
 * this the only symptom is a failure email, and the analyst can sit dead for
 * weeks while the weekly pulse arrives as usual. Exits 0 once reported: a
 * daily email for a condition only the user can fix is noise, and the weekly
 * pulse carries the warning until it clears.
 */
export async function recordAnalystOutage(outage, { today } = {}) {
  const led = await loadLedger();
  const date = today ?? new Date().toISOString().slice(0, 10);
  const prior = led.analyst_status;
  const isNew = !prior?.offline_since || prior.kind !== outage.kind;

  led.analyst_status = {
    state: 'offline',
    kind: outage.kind,
    offline_since: isNew ? date : prior.offline_since,
    last_checked: date,
    detail: outage.message,
  };
  await saveLedger(led);

  if (isNew) {
    await sendMessage(
      `⚠️ <b>The analyst is offline</b>\n\n${OUTAGE_TEXT[outage.kind]}\n\n` +
        'Your holdings, the scoreboard and the weekly pulse are unaffected — ' +
        'only new buy/sell ideas are paused. Nothing needs to be sold or moved.',
    );
  }
  return { offline: true, kind: outage.kind, notified: isNew, since: led.analyst_status.offline_since };
}

/**
 * Pure state change: flip an offline analyst back to ok. Returns the date it
 * went offline, or null when there was nothing to clear. Kept separate from the
 * message and the save so the recovery path can be tested without the network.
 */
export function markAnalystOnline(led, today) {
  if (led.analyst_status?.state !== 'offline') return null;
  const since = led.analyst_status.offline_since;
  led.analyst_status = { state: 'ok', last_checked: today ?? new Date().toISOString().slice(0, 10) };
  return since;
}

/**
 * Clear the outage flag after a good run, persist it, and say so. The save
 * happens here, not at the end of the cycle: the usual outcome of a screen is
 * "nothing to propose", which returns early and would otherwise drop the change.
 * Saving before the message means a failed send cannot leave the flag set and
 * repeat the announcement every day.
 */
async function clearAnalystOutage(led, { today } = {}) {
  const since = markAnalystOnline(led, today);
  if (since == null) return false;
  await saveLedger(led);
  await sendMessage(`✅ The analyst is back online (was offline since ${since}). Screening resumes.`);
  return true;
}

function shortId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

export async function runCycle() {
  // Kill switch: pause everything, send "paused", do not call the analyst.
  if (config.killSwitch) {
    await sendMessage('⏸️ Experiment paused (kill switch on). No proposals this cycle.');
    return { paused: true };
  }

  const { led, portfolio, report } = await gatherState();

  // Don't pile on: if proposals are still awaiting your action (you haven't
  // approved/rejected/filled them yet), skip this screen rather than propose
  // overlapping trades. Resumes automatically once the queue is clear.
  const unresolved = Object.values(led.telegram_state.pending).filter((p) =>
    ['proposed', 'approved', 'modify'].includes(p.status),
  );
  if (unresolved.length) {
    console.log(`Skipping screen — ${unresolved.length} proposal(s) still awaiting your action.`);
    return { paused: false, skipped: true };
  }

  const analyst = await runAnalyst({ portfolio, report });
  await clearAnalystOutage(led);
  const { accepted, rejected } = validateProposals(analyst.proposals, portfolio, {
    allowSpeculative: config.allowSpeculative,
    allowExotic: config.allowExotic,
  });

  // Stay silent when there's nothing to act on. This is the common case for a
  // low-turnover strategy — we only ping when the analyst has surfaced a real
  // opportunity. Everything else is logged to the run for the record only.
  if (accepted.length === 0) {
    console.log(`No actionable proposal this screen. cycle_note: ${analyst.cycle_note}`);
    if (analyst.do_nothing_is_correct_if) console.log(`do_nothing_is_correct_if: ${analyst.do_nothing_is_correct_if}`);
    for (const r of rejected) {
      console.log(`Guardrail-blocked: ${r.proposal.action} ${r.proposal.instrument} — ${r.reasons.join('; ')}`);
    }
    return { paused: false, accepted: 0, rejected: rejected.length, messaged: false };
  }

  // There IS an opportunity — introduce it, then send each proposal to approve.
  const header = [`💡 Screened a new opportunity — ${report.date}`, analyst.cycle_note].filter(Boolean).join('\n');
  await sendMessage(header);

  for (const p of accepted) {
    const id = shortId();
    const msg = await sendProposal(p, id);
    led.telegram_state.pending[id] = {
      proposal: p,
      status: 'proposed',
      message_id: msg.message_id,
      original_text: formatProposal(p),
      created: new Date().toISOString(),
    };
  }

  // Since we're already messaging, surface any guardrail rejections for context.
  for (const r of rejected) {
    await sendMessage(
      `🚫 Guardrail blocked: ${r.proposal.action?.toUpperCase()} ${r.proposal.instrument}\n` +
        r.reasons.map((x) => `• ${x}`).join('\n'),
    );
  }

  await saveLedger(led);
  return { paused: false, accepted: accepted.length, rejected: rejected.length, messaged: true };
}

// Run when invoked directly.
if (import.meta.url === `file://${process.argv[1]}`) {
  runCycle()
    .then((r) => console.log('cycle:', JSON.stringify(r)))
    .catch((err) => {
      // The screen starts from "do nothing", so a skipped day costs nothing;
      // an API that is rate-limited or overloaded is not worth an alert.
      // Anything else is a real defect and must still fail loudly.
      if (isTransientNetworkError(err)) {
        console.warn(
          `cycle: transient failure (${err.message}) — skipping today's screen; the next run continues.`,
        );
        return;
      }
      // Only the account holder can fix this one, so report it where they will
      // see it and stop mailing a failure every weekday until they do.
      const outage = classifyAccountError(err);
      if (outage) {
        return recordAnalystOutage(outage)
          .then((r) => console.warn(`cycle: analyst offline (${outage.kind}) since ${r.since} — ${outage.message}`))
          .catch((e) => {
            console.error('cycle: could not report the outage:', e);
            process.exit(1);
          });
      }
      console.error(err);
      process.exit(1);
    });
}
