/**
 * 選用的 Git 同步：把 JSON 備份目錄提交到 Git，並推送到遠端倉庫。
 *
 * - 修改後會等待一段時間（GIT_COMMIT_DELAY_MS）再提交，把短時間內的多次修改合併為一次提交。
 * - 機器人的資料庫是唯一的資料來源，遠端倉庫只是備份。若遠端有其他提交（例如有人直接修改），
 *   推送前會以「保留本機內容」的方式合併（git merge -s ours），遠端的修改會留在歷史中但不會套用。
 * - 第一次啟用時，若備份目錄是空的而遠端已有資料，會從遠端取回，方便在新主機上還原。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 隱藏網址中的帳號密碼或 token */
export function redact(text) {
  return String(text).replace(/(\w+:\/\/)[^/@\s]+@/g, '$1***@');
}

export class GitSync {
  /**
   * @param {{dir: string, remote?: string|null, branch?: string, authorName: string, authorEmail: string,
   *          commitDelayMs?: number, logger?: Console}} options
   */
  constructor({ dir, remote = null, branch = 'main', authorName, authorEmail, commitDelayMs = 15_000, logger = console }) {
    this.dir = dir;
    this.remote = remote;
    this.branch = branch;
    this.authorName = authorName;
    this.authorEmail = authorEmail;
    this.commitDelayMs = commitDelayMs;
    this.logger = logger;
    this.pending = [];
    this.timer = null;
    this.queue = Promise.resolve();
    this.status = {
      lastCommitAt: null,
      lastCommit: null,
      lastPushAt: null,
      lastError: null,
      unpushed: false,
    };
  }

  async git(args, { allowFail = false } = {}) {
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd: this.dir,
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_AUTHOR_NAME: this.authorName,
          GIT_AUTHOR_EMAIL: this.authorEmail,
          GIT_COMMITTER_NAME: this.authorName,
          GIT_COMMITTER_EMAIL: this.authorEmail,
        },
      });
      return stdout.trim();
    } catch (err) {
      if (allowFail) return null;
      const detail = redact((err.stderr || err.message || '').trim());
      throw new Error(`git ${args[0]} 失敗：${detail}`);
    }
  }

  /** 依序執行 Git 操作，避免同時執行 */
  enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * 初始化備份目錄的 Git 倉庫。必須在寫入備份檔案之前呼叫，
   * 才能在備份目錄為空時從遠端取回資料。
   * @returns {Promise<{restoredFromRemote: boolean}>}
   */
  init() {
    return this.enqueue(async () => {
      fs.mkdirSync(this.dir, { recursive: true });
      let restoredFromRemote = false;
      const isRepo = fs.existsSync(`${this.dir}/.git`);
      if (!isRepo) {
        await this.git(['init', '--quiet']);
        await this.git(['symbolic-ref', 'HEAD', `refs/heads/${this.branch}`]);
      }
      if (this.remote) {
        const current = await this.git(['remote', 'get-url', 'origin'], { allowFail: true });
        if (current === null) await this.git(['remote', 'add', 'origin', this.remote]);
        else if (current !== this.remote) await this.git(['remote', 'set-url', 'origin', this.remote]);
      }
      if (!isRepo && this.remote) {
        const fetched = await this.fetchRemote();
        if (fetched) {
          const empty = fs.readdirSync(this.dir).every((name) => name === '.git');
          // 備份目錄是空的：取回遠端資料；否則以本機內容為準，接在遠端歷史之後
          await this.git(empty ? ['reset', '--hard', '--quiet', 'FETCH_HEAD'] : ['reset', '--quiet', 'FETCH_HEAD']);
          restoredFromRemote = empty;
        }
      }
      return { restoredFromRemote };
    });
  }

  /** 取回遠端分支；遠端沒有該分支（例如空倉庫）時回傳 false */
  async fetchRemote() {
    const refs = await this.git(['ls-remote', '--heads', 'origin', this.branch]);
    if (!refs) return false;
    await this.git(['fetch', '--quiet', 'origin', this.branch]);
    return true;
  }

  /**
   * 記錄一項變更，稍後一起提交。
   * @param {string} message
   */
  schedule(message) {
    this.pending.push(message);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch(() => {});
    }, this.commitDelayMs);
    this.timer.unref?.();
  }

  /**
   * 立即提交並推送所有變更。
   * @returns {Promise<{committed: boolean, pushed: boolean}>}
   */
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const messages = this.pending.splice(0);
    return this.enqueue(async () => {
      try {
        const committed = await this.commit(messages);
        let pushed = false;
        if (this.remote && (committed || this.status.unpushed)) {
          await this.push();
          pushed = true;
        }
        this.status.lastError = null;
        return { committed, pushed };
      } catch (err) {
        this.status.lastError = { at: Date.now(), message: err.message };
        this.logger.error(`[git] ${err.message}`);
        throw err;
      }
    });
  }

  async commit(messages) {
    await this.git(['add', '--all']);
    const changed = await this.git(['status', '--porcelain']);
    if (!changed) return false;
    const unique = [...new Set(messages)];
    const subject = unique.length === 1 ? unique[0] : `更新卡包（${unique.length || '多'} 項變更）`;
    const body = unique.length > 1 ? `\n\n${unique.map((m) => `- ${m}`).join('\n')}` : '';
    await this.git(['commit', '--quiet', '--no-verify', '-m', `${subject}${body}`]);
    this.status.lastCommitAt = Date.now();
    this.status.lastCommit = await this.git(['rev-parse', '--short', 'HEAD']);
    if (this.remote) this.status.unpushed = true;
    return true;
  }

  async push() {
    const args = ['push', '--quiet', 'origin', `HEAD:refs/heads/${this.branch}`];
    const ok = await this.git(args, { allowFail: true });
    if (ok === null) {
      // 遠端有本機沒有的提交：合併但保留本機內容後再推送一次
      if (await this.fetchRemote()) {
        await this.git([
          'merge', '--quiet', '--no-edit', '--allow-unrelated-histories', '-s', 'ours',
          '-m', '合併遠端變更（保留機器人資料）', 'FETCH_HEAD',
        ]);
      }
      await this.git(args);
    }
    this.status.lastPushAt = Date.now();
    this.status.unpushed = false;
  }
}
