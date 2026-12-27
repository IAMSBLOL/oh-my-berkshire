// 两个执行复用同一个已存在的业务 Session，各自拥有一条执行记录。
type Id = "first" | "second";
type Status = "absent" | "running" | "completed" | "failed";
type Outcome = "completed" | "failed";
let rows: Record<Id, Status> = { first: "absent", second: "absent" };
let replies: Record<Id, Status> = { first: "absent", second: "absent" };
let settled: Record<Id, Status> = { first: "absent", second: "absent" };

// PrismaExecutionStore.start 插入记录。
export function start(id: Id): void {
  if (rows[id] !== "absent") return;
  rows[id] = "running";
}

// Runtime 恢复或执行结束，尚未写入终态。
export function settle(id: Id, outcome: Outcome): void {
  if (rows[id] !== "running" || settled[id] !== "absent") return;
  settled[id] = outcome;
}

// PrismaExecutionStore.finish 只允许更新该执行的 running 记录。
export function finish(id: Id, target: Id): void {
  if (settled[id] === "absent" || replies[id] !== "absent") return;
  if (id !== target || rows[target] !== "running") return;
  rows[target] = settled[id];
  replies[id] = settled[id];
}

export const repliesMatchTheirOwnRows = () =>
  (replies.first === "absent" || rows.first === replies.first) &&
  (replies.second === "absent" || rows.second === replies.second);

export const unfinishedRowsHaveNoResult = () =>
  (replies.first !== "absent" || rows.first === "absent" || rows.first === "running") &&
  (replies.second !== "absent" || rows.second === "absent" || rows.second === "running");
