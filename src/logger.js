const levels = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const configuredLevel = levels[process.env.LOG_LEVEL] ?? levels.info;

function write(level, message, meta) {
  if (levels[level] < configuredLevel) {
    return;
  }

  const suffix = meta === undefined ? "" : ` ${JSON.stringify(meta)}`;
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}${suffix}`;
  const output = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  output(line);
}

export const logger = {
  debug: (message, meta) => write("debug", message, meta),
  info: (message, meta) => write("info", message, meta),
  warn: (message, meta) => write("warn", message, meta),
  error: (message, meta) => write("error", message, meta),
};
