type Caller = "first" | "second";

let runtimeOpen = true;
let harnessClosed = false;
let operationStarted = false;
let operationActive = false;
let waiting = { first: false, second: false };
let finished = { first: false, second: false };

function finishWaitingCallers(): void {
  if (!harnessClosed || operationActive) return;
  if (waiting.first) {
    waiting.first = false;
    finished.first = true;
  }
  if (waiting.second) {
    waiting.second = false;
    finished.second = true;
  }
}

export function beginClose(caller: Caller): void {
  // 对应 RuntimeImplementation.close 的同步状态转换。
  if (finished[caller] || waiting[caller]) return;
  if (runtimeOpen) runtimeOpen = false;
  if (harnessClosed && !operationActive) {
    finished[caller] = true;
    return;
  }

  waiting[caller] = true;
}

export function startOperation(): void {
  // 对应 Runtime 注册 Session 操作后进入 Harness API。
  if (!runtimeOpen || operationStarted) return;
  operationStarted = true;
  operationActive = true;
}

export function finishOperation(): void {
  // 对应 Harness API Promise settle 并从 Runtime 在途集合移除。
  if (!operationActive) return;
  operationActive = false;
  finishWaitingCallers();
}

export function finishHarnessClose(): void {
  // 对应 Harness.close() Promise 完成后等待方继续执行。
  if (harnessClosed) return;
  harnessClosed = true;
  finishWaitingCallers();
}

export const closeDoesNotFinishBeforeHarnessOrOperation = () =>
  (!finished.first || (harnessClosed && !operationActive)) &&
  (!finished.second || (harnessClosed && !operationActive));
