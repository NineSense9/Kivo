const { parentPort, workerData } = require("node:worker_threads");
const { Library } = require("./library.cjs");
const { opts, action, args = {}, signal } = workerData;
const stop = () => Atomics.load(new Int32Array(signal), 0) !== 0;
async function run() {
  const db = new Library(opts);
  try {
    switch (action) {
      case "scan":
        return await db.scan(stop, (status) => parentPort.postMessage({ status }));
      case "info":
        return db.info();
      case "search":
        return db.search({
          q: args.q,
          agent: args.agent,
          page: args.page,
          star: args.star,
          by: args.by,
          asc: args.asc,
          prices: args.prices,
        });
      case "read":
        return db.read(args.id, args.start);
      case "handoff":
        return db.handoff(args.id, args.nodeName);
      case "pin":
        return db.pin(args.id, args.value);
      case "clear":
        return db.clear();
      default:
        throw Error("不支持该操作");
    }
  } finally {
    db.close();
  }
}
run().then(
  (data) => parentPort.postMessage({ data }),
  () =>
    parentPort.postMessage({
      error: stop() ? "索引已取消，已完成分批写入的记录仍保留。" : "读取失败，请检查目录权限和本机可用空间。",
    }),
);
