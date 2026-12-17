/**
 * 结构化日志：一条事件一行，字段固定，可选写文件。
 *
 * 用途是"出了问题能查"：调度触发失败、回合失败、审批被打回都记一条，
 * 带角色名与事件名。默认输出到控制台；设置 JARDIAS_LOG_FILE 后追加 JSONL。
 */

import { appendFileSync } from "node:fs";

export interface LogFields {
  [key: string]: unknown;
}

export type LogLevel = "info" | "warn" | "error";

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  /** 追加写入的文件；不给就只写控制台。 */
  filePath?: string;
  /** 控制台输出函数，测试可替换。 */
  consoleImpl?: (line: string) => void;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const consoleImpl = options.consoleImpl ?? ((line: string) => console.log(line));

  function write(level: LogLevel, event: string, fields: LogFields = {}): void {
    const record = {
      time: new Date().toISOString(),
      level,
      event,
      ...fields,
    };
    const line = JSON.stringify(record);
    consoleImpl(line);
    if (options.filePath) {
      try {
        appendFileSync(options.filePath, `${line}\n`, "utf8");
      } catch (error) {
        consoleImpl(JSON.stringify({ level: "error", event: "log.write-failed", error: String(error) }));
      }
    }
  }

  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}
