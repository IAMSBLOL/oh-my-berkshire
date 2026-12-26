type Caller = "first" | "second";

let runtimeOpen = true;
let harnessClosed = false;
let waiting = { first: false, second: false };
let finished = { first: false, second: false };

export function beginClose(caller: Caller): void {
  // 对应 RuntimeImplementation.close 的同步状态转换。
  if (finished[caller] || waiting[caller]) return;
  if (runtimeOpen) runtimeOpen = false;
  if (harnessClosed) {
    finished[caller] = true;
    return;
  }

  waiting[caller] = true;
}

export function finishHarnessClose(): void {
  // 对应 Harness.close() Promise 完成后等待方继续执行。
  if (harnessClosed) return;
  harnessClosed = true;
  if (waiting.first) {
    waiting.first = false;
    finished.first = true;
  }
  if (waiting.second) {
    waiting.second = false;
    finished.second = true;
  }
}

export const closeDoesNotFinishBeforeHarness = () =>
  (!finished.first || harnessClosed) && (!finished.second || harnessClosed);
