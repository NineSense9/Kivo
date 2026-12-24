const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

async function optional(read) {
  try {
    return await read();
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Check every existing component. A lexical prefix alone does not contain a junction.
async function directory(home, dir) {
  const rel = path.relative(home, dir);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw Error("Skill 目录超出边界：" + dir);
  }
  let current = home;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    const stat = await optional(() => fs.lstat(current));
    if (!stat) return false;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("拒绝链接或非普通目录：" + current);
  }
  return true;
}

// Unlike the distribution digest, include hidden files, empty directories and
// link destinations. Never follow a link. Hash large local files incrementally.
async function snapshot(home, dir) {
  if (!await directory(home, dir)) return null;
  const hash = crypto.createHash("sha256");
  async function visit(file) {
    const stat = await fs.lstat(file);
    const name = path.relative(dir, file);
    hash.update(JSON.stringify([name, stat.mode]));
    if (stat.isSymbolicLink()) {
      hash.update(JSON.stringify(await fs.readlink(file)));
    } else if (stat.isDirectory()) {
      for (const child of (await fs.readdir(file)).sort()) await visit(path.join(file, child));
    } else if (stat.isFile()) {
      const bytes = crypto.createHash("sha256");
      const handle = await fs.open(file, "r");
      try {
        for await (const chunk of handle.createReadStream({ autoClose: false })) bytes.update(chunk);
      } finally {
        await handle.close();
      }
      hash.update(bytes.digest());
    } else {
      throw Error("无法核验特殊文件：" + file);
    }
  }
  await visit(dir);
  return hash.digest("hex");
}

async function readJson(file) {
  const raw = await optional(() => fs.readFile(file, "utf8"));
  return raw === null ? null : JSON.parse(raw);
}

async function writeJson(file, value) {
  const tmp = file + "." + crypto.randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), { flag: "wx", flush: true });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

function transactions({ rootDir, backupsDir, receiptPath, targetDir, safeSkillSlug }) {
  const queues = new Map();
  const journalPath = home => path.join(rootDir(home), "pending-transaction.json");
  const archive = (home, id, index) => path.join(backupsDir(home), id + "-" + index);

  async function lastReceipt(home) {
    const receipt = await readJson(receiptPath(home)).catch(error => {
      throw Error("读取 Skill 同步回执失败：" + error.message, { cause: error });
    });
    if (receipt?.rolledBack) return null;
    if (receipt && (!Array.isArray(receipt.operations) || (receipt.home && path.resolve(receipt.home) !== home))) {
      throw Error("Skill 同步回执无效，请检查本机备份");
    }
    return receipt;
  }

  function validatePaths(home, moves) {
    const seen = new Set();
    for (const { agent, target, incoming, outgoing } of moves) {
      if (path.join(targetDir(agent, home), safeSkillSlug(path.basename(target))) !== target) {
        throw Error("Skill 目标路径越界：" + target);
      }
      for (const file of [target, incoming, outgoing]) {
        if (!file) continue;
        if (file !== target && path.dirname(file) !== backupsDir(home)) throw Error("Skill 备份路径越界：" + file);
        const key = process.platform === "win32" ? file.toLowerCase() : file;
        if (seen.has(key)) throw Error("Skill 事务路径重复：" + file);
        seen.add(key);
      }
    }
  }

  async function move(home, from, to) {
    if (!await directory(home, from) || await directory(home, to)) {
      throw Error("目录已变更，无法切换：" + from + " → " + to);
    }
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
  }

  // Only discard distribution copies, after recovery no longer needs them.
  async function discardStages(home, moves) {
    for (const { incoming, after } of moves) {
      if (!incoming || !path.basename(incoming).startsWith(".stage-")) continue;
      if (await snapshot(home, incoming) === after) await fs.rm(incoming, { recursive: true });
    }
  }

  // The journal precedes every move. Each rename records its own progress in
  // the presence of the unique incoming/outgoing directory, even on a crash
  // between two instructions. Publishing the receipt is the only commit point.
  async function recover(home) {
    await directory(home, rootDir(home));
    const journal = await readJson(journalPath(home));
    if (!journal) return;
    const { id, moves } = journal;
    if (!id || !Array.isArray(moves) || !moves.length) throw Error("Skill 恢复日志不完整");
    validatePaths(home, moves);
    const receipt = await readJson(receiptPath(home));
    const committed = receipt?.id === id;
    if (!committed) {
      const failures = [];
      for (const { target, incoming, outgoing, before, after } of [...moves].reverse()) {
        try {
          const published = incoming && !await directory(home, incoming);
          const original = outgoing && await snapshot(home, outgoing);
          if (outgoing && !original && (published || !await directory(home, target))) {
            throw Error("备份缺失：" + outgoing);
          }
          if (original && original !== before) throw Error("备份已变更：" + outgoing);
          if (published) {
            if (await snapshot(home, target) !== after) throw Error("切换后文件已变更：" + target);
            await move(home, target, incoming);
          }
          if (original) await move(home, outgoing, target);
        } catch (error) {
          failures.push(error.message);
        }
      }
      if (failures.length) throw Error("Skill 恢复冲突，已保留日志和备份 " + backupsDir(home) + "。" + failures.join("。"));
    }
    await fs.unlink(journalPath(home));
    if (!committed) await discardStages(home, moves);
  }

  // Electron already has a single-instance lock. Serialize overlapping IPC
  // calls, including refreshes, so reads never recover an active transaction.
  function run(home, work) {
    const key = path.resolve(home);
    const previous = queues.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(async () => {
      await recover(key);
      return work(key);
    }).finally(() => {
      if (queues.get(key) === result) queues.delete(key);
    });
    queues.set(key, result);
    return result;
  }

  async function apply(home, moves, receipt) {
    validatePaths(home, moves);
    try {
      await writeJson(journalPath(home), { id: receipt.id, moves });
    } catch (error) {
      await discardStages(home, moves);
      throw error;
    }
    try {
      for (const { target, incoming, outgoing, before, after } of moves) {
        if (await snapshot(home, target) !== before) throw Error("目标已变更，请重新预览：" + target);
        if (outgoing) {
          await move(home, target, outgoing);
          if (await snapshot(home, outgoing) !== before) throw Error("备份校验失败：" + outgoing);
        }
        if (incoming) {
          await move(home, incoming, target);
          if (await snapshot(home, target) !== after) throw Error("同步后校验失败：" + target);
        }
      }
      await writeJson(receiptPath(home), receipt);
    } catch (error) {
      try {
        await recover(home);
      } catch (recovery) {
        throw Error(error.message + "。" + recovery.message, { cause: error });
      }
      throw error;
    }
    // A leftover committed journal can be cleared on the next access.
    await fs.unlink(journalPath(home)).catch(() => {});
  }

  async function rollback(input, home) {
    const receipt = await lastReceipt(home);
    if (input?.operations && !isDeepStrictEqual(input, receipt)) throw Error("同步回执已失效，请刷新后重试");
    if (!receipt?.operations.length) return { ok: true, restored: 0 };
    const legacy = receipt.version == null;
    if (!legacy && receipt.version !== 2) throw Error("暂不支持该同步回执版本");
    const id = crypto.randomUUID();
    const moves = receipt.operations.map((op, index) => ({
      agent: op.agent,
      target: op.target || op.to,
      incoming: op.backup,
      outgoing: op.action === "remove" ? null : archive(home, id, index),
    }));
    validatePaths(home, moves);
    const conflict = message => ({ ok: false, restored: 0, message: "撤销冲突，整批保持原状。" + message });
    for (const [index, move] of moves.entries()) {
      const op = receipt.operations[index];
      if (!["update", "add", "remove"].includes(op.action) || Boolean(op.backup) !== (op.action !== "add")) {
        return conflict("请检查备份回执：" + move.target);
      }
      move.before = await snapshot(home, move.target);
      if (Boolean(move.before) !== Boolean(move.outgoing) || (!legacy && move.before !== op.after)) {
        return conflict("同步后目标已有变更：" + move.target);
      }
      move.after = move.incoming ? await snapshot(home, move.incoming) : null;
      if ((move.incoming && !move.after) || (!legacy && move.after !== op.before)) {
        return conflict("备份缺失或内容已变更：" + move.incoming);
      }
    }
    const retained = legacy ? moves.map(m => m.outgoing).filter(Boolean) : [];
    await apply(home, moves, { id, rolledBack: receipt.id, retained });
    // Old receipts cannot prove the current contents. Keep those copies and
    // return their exact paths. Never discard a concurrently changed tree.
    if (!legacy) {
      for (const { outgoing, before } of moves) {
        if (!outgoing) continue;
        try {
          if (await snapshot(home, outgoing) !== before) retained.push(outgoing);
          else await fs.rm(outgoing, { recursive: true });
        } catch {
          retained.push(outgoing);
        }
      }
    }
    return { ok: true, restored: moves.length, retained };
  }

  return { run, lastReceipt, rollback, archive, apply };
}

module.exports = { directory, snapshot, readJson, writeJson, transactions };
