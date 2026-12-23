// The clock of the rehearsal (rehearsal.ts). It does not really wait: whenever there is nothing to do, it jumps to the
// time of the earliest timer. Just running faster would change the order: a 10-second time limit would go off before
// 300 writes finish. `Date` follows this clock too, because the rate limit of BulkWriter and the user's
// `while (Date.now() < end)` measure time with it.
//
// Requests in a rehearsal are answered at once (transport.ts), so all work finishes in microtasks. If the next task has
// come, there is nothing left to do.

type Alarm = { at: number; run: () => void }

/**
 * Once this much time has passed or this many timers have gone off, the code is waiting for something
 * (`while (!done) await sleep(500)`), and it will not come from made-up answers.
 */
const LONGEST_MS = 60 * 60 * 1000
const MOST_RINGS = 2000

const alarms = new Set<Alarm>()
let passed = 0
let rings = 0
let isTurning = false
let turn = () => {}

export function setAlarm(run: () => void, ms: unknown): Alarm {
  const alarm = { at: passed + Math.max(1, Number(ms) || 0), run }

  alarms.add(alarm)
  wind()

  return alarm
}

export function clearAlarm(alarm: Alarm) {
  alarms.delete(alarm)
}

function wind() {
  if (!isTurning && !isClockOver() && alarms.size > 0) {
    isTurning = true
    turn()
  }
}

function ring() {
  isTurning = false

  let next: Alarm | undefined

  for (const alarm of alarms) {
    if (next === undefined || alarm.at < next.at) {
      next = alarm
    }
  }

  if (next !== undefined) {
    alarms.delete(next)
    // The SDK uses a 0 ms timer for every request. 3,000 writes are not waiting.
    rings += Number(next.at > passed + 1)
    passed = Math.max(passed, next.at)
    wind()
    next.run()
  }
}

/**
 * Replaces the clock of this Worker. INFO: driven by timers, the browser would add 4 ms to every nested `setTimeout`.
 */
export function startClock(scope: { Date: DateConstructor }) {
  const { port1, port2 } = new MessageChannel()
  const { Date: RealDate } = scope
  const now = () => RealDate.now() + passed

  port1.onmessage = ring
  turn = () => port2.postMessage(null)
  scope.Date = new Proxy(RealDate, {
    apply: () => new RealDate(now()).toString(),
    construct: (target, args, self) =>
      Reflect.construct(target, args.length === 0 ? [now()] : args, self === scope.Date ? target : self),
    get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
  })
}

/** Whether nothing will come however long we wait. Always false in a Worker that really runs. */
export function isClockOver(): boolean {
  return passed >= LONGEST_MS || rings >= MOST_RINGS
}
