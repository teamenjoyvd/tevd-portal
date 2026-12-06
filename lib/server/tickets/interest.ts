// 2607-DEV-593: "Interested in joining?" is offered from the start of the
// event until its end. The end is also when the device cookie that proves the
// place is held on this device expires, so the page and the action agree.

export function interestWindowOpen(event: { start_time: string; end_time: string }, now = Date.now()): boolean {
  return now >= Date.parse(event.start_time) && now < Date.parse(event.end_time)
}
