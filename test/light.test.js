"use strict";

const assert = require("node:assert/strict");
const fs = require("fs/promises");
const path = require("path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const { createEnvReader } = require("../src/lib/config");
const { runPluginJob } = require("../src/lib/runner");
const { readJobState, writeJobState } = require("../src/lib/stateStore");
const { loadLightConfig } = require("../src/jobs/light/config");
const { effectiveSchedule } = require("../src/jobs/light/effectiveSchedule");
const { buildGeminiPrompt, changedWindowsForPrompt, trimPeriodsForPrompt } = require("../src/jobs/light/geminiClient");
const { createDefaultState, createMockServer, renderPoeHtml } = require("../src/jobs/light/mockServer");
const { PoeResponse, parseLightSchedule } = require("../src/jobs/light/parser");
const { findPendingOutageReminder, getChangedDays, getRelevantChangedDays, lightPlugin, previousScheduleForDay } = require("../src/jobs/light/plugin");
const { createMemoryLogger, createSilentLogger, createTempDir, createTextResponse } = require("./helpers");

function row(statuses) {
  return `<tr><td>label</td>${statuses
    .map((status) => `<td class="light_${status}"></td>`)
    .join("")}</tr>`;
}

function createPoeHtml(selectedToday = [1, 1, 2, 3], selectedTomorrow = [2, 2, 1]) {
  return `
    <html>
      <body>
        <div class="gpvinfodetail"><span>ignored</span><span>Updated 10:00</span></div>
        <table>
          <tbody>
            ${row([1])}
            ${row([2])}
            ${row([3])}
            ${row(selectedToday)}
          </tbody>
        </table>
        ${selectedTomorrow === null ? "" : `<table>
          <tbody>
            ${row([1])}
            ${row([2])}
            ${row([3])}
            ${row(selectedTomorrow)}
          </tbody>
        </table>`}
      </body>
    </html>
  `;
}

function buildLightConfig(dir, overrides = {}) {
  const env = {
    TG_BOT_TOKEN: "tg-token",
    TG_CHAT_ID: "tg-chat",
    LIGHT_PIN_TODAY_SCHEDULE: "false", LIGHT_SCHEDULE_IMAGE_ENABLED: "false",
    LIGHT_QUEUE: "2",
    LIGHT_SUB_QUEUE: "2",
    LIGHT_LOCK_FILE_PATH: path.join(dir, "light.lock"),
    LIGHT_STATE_FILE_PATH: path.join(dir, "light-state.json"),
    LOG_FILE_PATH: path.join(dir, "light.log"),
    LIGHT_HTTP_RETRY_BASE_DELAY_MS: "100",
    LIGHT_TG_HTTP_RETRY_BASE_DELAY_MS: "100",
    ...overrides
  };

  return loadLightConfig(env, createEnvReader(env, { cwd: dir }));
}

function createLightFetch(html, onTelegram) {
  return async (url, options = {}) => {
    if (String(url).includes("api.telegram.org")) {
      if (onTelegram) {
        onTelegram(JSON.parse(options.body));
      }
      return createTextResponse(200, JSON.stringify({ ok: true }));
    }

    return createTextResponse(200, html);
  };
}

test("light config reads LIGHT keys and falls back to xbar VAR keys", async () => {
  const dir = await createTempDir();
  const env = {
    TG_BOT_TOKEN: "tg-token",
    TG_CHAT_ID: "tg-chat",
    VAR_QUEUE: "4",
    VAR_SUB_QUEUE: "2",
    LIGHT_LOCK_FILE_PATH: path.join(dir, "light.lock"),
    LIGHT_STATE_FILE_PATH: path.join(dir, "light-state.json")
  };
  const config = loadLightConfig(env, createEnvReader(env, { cwd: dir }));

  assert.equal(config.poe.queue, 4);
  assert.equal(config.poe.subQueue, 2);
  assert.equal(config.telegram.chatId, "tg-chat");
  assert.equal(config.job.useStub, false);
  assert.equal(config.job.treatYellowAsGreen, true);
  assert.equal(config.job.stubFilePath, path.resolve(dir, "light-example.html"));
  assert.equal(config.gemini.enabled, false);
});

test("light config can keep yellow periods tentative", async () => {
  const dir = await createTempDir();
  const config = buildLightConfig(dir, { LIGHT_TREAT_YELLOW_AS_GREEN: "false" });
  assert.equal(config.job.treatYellowAsGreen, false);
});

test("light image layout defaults to horizontal and accepts vertical", async () => {
  const dir = await createTempDir();
  assert.equal(buildLightConfig(dir).job.scheduleImageLayout, "horizontal");
  assert.equal(buildLightConfig(dir, { LIGHT_SCHEDULE_IMAGE_LAYOUT: "vertical" }).job.scheduleImageLayout, "vertical");
  assert.throws(() => buildLightConfig(dir, { LIGHT_SCHEDULE_IMAGE_LAYOUT: "diagonal" }),
    /LIGHT_SCHEDULE_IMAGE_LAYOUT must be horizontal or vertical/);
});

test("light config defaults Gemini to flash lite latest model", async () => {
  const dir = await createTempDir();
  const config = buildLightConfig(dir, {
    GEMINI_API_KEY: "gemini-key", LIGHT_CHANGE_SUMMARY_PROVIDER: "gemini"
  });

  assert.equal(config.gemini.enabled, true);
  assert.equal(config.gemini.model, "models/gemini-flash-lite-latest");
});

test("local summaries are the default even when a Gemini key exists", async () => {
  const dir = await createTempDir();
  const config = buildLightConfig(dir, { GEMINI_API_KEY: "unused-key" });
  assert.equal(config.job.changeSummaryProvider, "local");
  assert.equal(config.gemini.enabled, false);
  assert.throws(() => buildLightConfig(dir, { LIGHT_CHANGE_SUMMARY_PROVIDER: "other" }),
    /LIGHT_CHANGE_SUMMARY_PROVIDER/);
});

test("single-queue local summary sends a revision without a Gemini request", async () => {
  const dir = await createTempDir();
  const oldSchedule = createDefaultState();
  oldSchedule.days.today["2.2"] = Array(48).fill(1);
  oldSchedule.days.today["2.2"].fill(2, 34, 36);
  const oldHtml = renderPoeHtml(oldSchedule);
  oldSchedule.days.today["2.2"].fill(2, 34, 37);
  const newHtml = renderPoeHtml(oldSchedule);
  const config = buildLightConfig(dir, { GEMINI_API_KEY: "unused-key", LIGHT_CURRENT_MINUTE: "0" });
  await writeJobState(config.job.stateFilePath, lightPlugin.getStateKey(config),
    parseLightSchedule(oldHtml, 2, 2), lightPlugin.getStateFingerprint(parseLightSchedule(oldHtml, 2, 2)));
  const messages = [];
  await runPluginJob(lightPlugin, {}, { config, logger: createSilentLogger(),
    fetchImpl: async (url, options) => {
      if (String(url).includes("generativelanguage.googleapis.com")) throw new Error("Unexpected Gemini request");
      if (String(url).includes("api.telegram.org")) {
        messages.push(JSON.parse(options.body).text);
        return createTextResponse(200, JSON.stringify({ ok: true }));
      }
      return createTextResponse(200, newHtml);
    }
  });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Відключення продовжено/);
  assert.match(messages[0], /Було[^]*Тепер/);
});

test("single-queue Gemini prompt follows green treatment of yellow", () => {
  const previous = effectiveSchedule(parseLightSchedule(createPoeHtml([2, 2, 3, 1]), 2, 2), true);
  const current = effectiveSchedule({
    ...parseLightSchedule(createPoeHtml([2, 3, 1, 1]), 2, 2),
    currentMinute: 0,
    treatYellowAsGreen: true
  }, true);
  const prompt = buildGeminiPrompt(previous, current);
  assert.match(prompt, /Жовтий період POE.*світлом/);
  assert.match(prompt, /🟢.*Відключення скорочено/);
  assert.doesNotMatch(prompt, /"state":3/);
});

test("Gemini context keeps one prior cell and the full outage crossing it", () => {
  const old = [
    { state: 2, startMin: 0, endMin: 30 },
    { state: 1, startMin: 30, endMin: 900 },
    { state: 2, startMin: 900, endMin: 960 },
    { state: 1, startMin: 960, endMin: 1440 }
  ];
  const now = [
    { state: 1, startMin: 0, endMin: 900 },
    { state: 2, startMin: 900, endMin: 990 },
    { state: 1, startMin: 990, endMin: 1440 }
  ];
  assert.deepEqual(trimPeriodsForPrompt(old, 970)[0], { state: 2, startMin: 900, endMin: 960 });
  assert.deepEqual(changedWindowsForPrompt(old, now, 970), [
    { startMin: 960, endMin: 990, oldState: 1, newState: 2 }
  ]);
  assert.deepEqual(changedWindowsForPrompt(old, now, 990), []);
  assert.equal(trimPeriodsForPrompt(old, null).length, 4);
});

test("light config allows localhost http mock URLs only", async () => {
  const dir = await createTempDir();
  const config = buildLightConfig(dir, {
    LIGHT_POE_URL: "http://127.0.0.1:3010/customs/dynamicgpv-info.php"
  });

  assert.equal(config.poe.url, "http://127.0.0.1:3010/customs/dynamicgpv-info.php");

  assert.throws(
    () =>
      buildLightConfig(dir, {
        LIGHT_POE_URL: "http://example.com/customs/dynamicgpv-info.php"
      }),
    /LIGHT_POE_URL must use https/
  );
});

test("light mock server renders parser-compatible POE HTML", () => {
  const state = createDefaultState();
  state.updatedAt = "Mock updated 12:30";
  state.days.today["5.1"] = Array.from({ length: 48 }, (_, index) =>
    index < 2 ? 1 : index < 4 ? 2 : 3
  );
  state.days.tomorrow["5.1"] = Array.from({ length: 48 }, (_, index) => (index < 4 ? 2 : 1));

  const schedule = parseLightSchedule(renderPoeHtml(state), 5, 1, {
    now: new Date("2026-06-30T01:15:00")
  });

  assert.equal(schedule.updatedAt, "Mock updated 12:30");
  assert.deepEqual(
    schedule.today.timePeriods.map(({ status, time, current, durationMinutes }) => ({
      status,
      time,
      current,
      durationMinutes
    })),
    [
      { status: 1, time: "00:00 - 01:00", current: false, durationMinutes: 60 },
      { status: 2, time: "01:00 - 02:00", current: true, durationMinutes: 60 },
      { status: 3, time: "02:00 - 24:00", current: false, durationMinutes: 1320 }
    ]
  );
  assert.equal(schedule.tomorrow.timePeriods[0].status, 2);
  assert.equal(schedule.tomorrow.timePeriods[0].durationMinutes, 120);
});

test("light mock server can override returned HTML from API", async () => {
  const server = createMockServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const customHtml = "<html><body><div class=\"gpvinfodetail\">custom mock</div></body></html>";
    const saveResponse = await fetch(`${baseUrl}/api/html`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html: customHtml })
    });
    const savePayload = await saveResponse.json();
    assert.equal(savePayload.mode, "custom");
    assert.equal(savePayload.html, customHtml);

    const endpointResponse = await fetch(`${baseUrl}/customs/dynamicgpv-info.php`);
    assert.equal(await endpointResponse.text(), customHtml);

    const resetResponse = await fetch(`${baseUrl}/api/html`, { method: "DELETE" });
    const resetPayload = await resetResponse.json();
    assert.equal(resetPayload.mode, "generated");
    assert.match(resetPayload.html, /turnoff-scheduleui-table/);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});

test("light parser preserves xbar row offset and segment grouping", () => {
  const schedule = parseLightSchedule(createPoeHtml(), 2, 2, {
    now: new Date("2026-06-30T00:15:00")
  });

  assert.equal(schedule.updatedAt, "Updated 10:00");
  assert.deepEqual(
    schedule.today.timePeriods.map(({ status, time, current, durationMinutes }) => ({
      status,
      time,
      current,
      durationMinutes
    })),
    [
      { status: 1, time: "00:00 - 01:00", current: true, durationMinutes: 60 },
      { status: 2, time: "01:00 - 01:30", current: false, durationMinutes: 30 },
      { status: 3, time: "01:30 - 02:00", current: false, durationMinutes: 30 }
    ]
  );
  assert.deepEqual(
    schedule.today.timePeriods.map(({ state, startMin, endMin }) => ({
      state,
      startMin,
      endMin
    })),
    [
      { state: 1, startMin: 0, endMin: 60 },
      { state: 2, startMin: 60, endMin: 90 },
      { state: 3, startMin: 90, endMin: 120 }
    ]
  );
  assert.equal(schedule.today.totalTimeOn, 90);
  assert.equal(schedule.today.totalTimeOff, 30);
});

test("light parser keeps the publication time of each day", () => {
  const html = [
    `<div class="gpvinfodetail"><table><tbody>${row([1])}</tbody></table><div>Оновлено: сьогодні 10:00</div></div>`,
    `<div class="gpvinfodetail"><table><tbody>${row([2])}</tbody></table><div>Оновлено: завтра 14:30</div></div>`
  ].join("");
  const schedule = parseLightSchedule(html, 1, 1);

  assert.equal(schedule.updatedAt, "Оновлено: сьогодні 10:00");
  assert.equal(schedule.tomorrow.updatedAt, "Оновлено: завтра 14:30");
});

test("light parser reads the new POE horizontal grid and ignores its vertical duplicate", async () => {
  const html = await fs.readFile(path.join(__dirname, "fixtures/poe-new-layout.html"), "utf8");
  const schedule = parseLightSchedule(html, 1, 1, { now: new Date("2026-10-27T10:15:00") });

  assert.deepEqual(schedule.today.timePeriods.map(({ status, startMin, endMin }) =>
    ({ status, startMin, endMin })), [
    { status: 1, startMin: 0, endMin: 480 },
    { status: 2, startMin: 480, endMin: 570 },
    { status: 3, startMin: 570, endMin: 600 },
    { status: 1, startMin: 600, endMin: 840 },
    { status: 2, startMin: 840, endMin: 930 },
    { status: 3, startMin: 930, endMin: 960 },
    { status: 1, startMin: 960, endMin: 1200 },
    { status: 2, startMin: 1200, endMin: 1290 },
    { status: 3, startMin: 1290, endMin: 1320 },
    { status: 1, startMin: 1320, endMin: 1440 }
  ]);
  assert.equal(schedule.today.totalTimeOff, 270);
  assert.deepEqual(schedule.tomorrow.timePeriods, []);
  assert.equal(schedule.updatedAt, "Оновлено: 27 жовтня 2026 09:35");
});

test("POE fast scan extracts validated schedule rows without a document", async () => {
  const { scanPoeSchedule } = require("../src/jobs/light/poeFastScan");
  const html = await fs.readFile(path.join(__dirname, "fixtures/poe-new-layout.html"), "utf8");
  const result = scanPoeSchedule(html);
  assert.equal(result.days[0].updatedAt, "Оновлено: 27 жовтня 2026 09:35");
  assert.equal(result.days[0].rows[0].queueKey, "1.1");
  assert.equal(result.days[0].rows[0].states.length, 48);
  assert.deepEqual(result.days[0].rows[0].states.slice(16, 20), [2, 2, 2, 3]);
  assert.equal(scanPoeSchedule("<div class='gpvinfodetail'>ГПВ не заплановано</div>"), null);
});

test("light parser uses scanned rows for the horizontal grid", async () => {
  const html = await fs.readFile(path.join(__dirname, "fixtures/poe-new-layout.html"), "utf8");
  const response = new PoeResponse(html);
  assert.equal(response.dom, undefined);
  const schedule = parseLightSchedule(response, 1, 1, { now: new Date("2026-10-27T10:15:00") });
  assert.equal(schedule.updatedAt, "Оновлено: 27 жовтня 2026 09:35");
  assert.equal(schedule.today.totalTimeOff, 270);
  assert.deepEqual(schedule.tomorrow.timePeriods, []);
});

test("fast scan keeps separate publication times and periods for both days", () => {
  const table = status => `<table class="gpv-table"><tbody><tr><td>1.1</td>${
    Array(48).fill(`<td class="gpv-s${status}"></td>`).join("")
  }</tr></tbody></table>`;
  const html = `<div class="gpvinfodetail">${table(1)}<div>Оновлено: сьогодні</div></div>
    <div class="gpvinfodetail">${table(2)}<div>Оновлено: завтра</div></div>`;
  const response = new PoeResponse(html);
  assert.equal(response.dom, undefined);
  const schedule = parseLightSchedule(response, 1, 1);
  assert.equal(schedule.updatedAt, "Оновлено: сьогодні");
  assert.equal(schedule.tomorrow.updatedAt, "Оновлено: завтра");
  assert.equal(schedule.today.totalTimeOn, 1440);
  assert.equal(schedule.tomorrow.totalTimeOff, 1440);
});

test("light parser rejects HTML without the selected schedule row", () => {
  assert.throws(
    () => parseLightSchedule("<html><body>Service unavailable</body></html>", 2, 2),
    /schedule/i
  );
});

test("light parser reuses one parsed POE response for multiple queues", () => {
  const html = renderPoeHtml(createDefaultState());
  const response = new PoeResponse(html);
  const now = new Date("2026-11-17T17:00:00Z");
  for (const [queue, subQueue] of [[1, 1], [2, 2], [3, 1]]) {
    assert.deepEqual(
      parseLightSchedule(response, queue, subQueue, { now }),
      parseLightSchedule(html, queue, subQueue, { now })
    );
  }
});

test("light parser treats an explicit table-free POE no-schedule response as all-day light", () => {
  const html = `<div class="gpvinfodetail"><p>На сьогодні <span>ГПВ не заплановано</span>.</p>
    <div>Оновлено 09.10.2026</div></div>`;
  const schedule = parseLightSchedule(html, 1, 1);
  assert.deepEqual(schedule.today.timePeriods.map(({ status, startMin, endMin }) =>
    ({ status, startMin, endMin })), [{ status: 1, startMin: 0, endMin: 1440 }]);
  assert.equal(schedule.today.totalTimeOn, 1440);
  assert.equal(schedule.today.totalTimeOff, 0);
  assert.equal(schedule.noScheduleToday, true);
  assert.deepEqual(schedule.tomorrow.timePeriods, []);
  assert.equal(schedule.updatedAt, "Оновлено 09.10.2026");
});

test("light parser accepts POE's notice that hourly outages are not forecast", () => {
  const html = `<div class="gpvinfodetail"> На <b style="color: red;">25 грудня 2026 року</b> застосування графіка погодинного відключення електроенергії у Полтавській області не прогнозується.<div style="text-align: end;font-size: 10px;">Оновлено: 25 грудня 2026 16:00</div></div>`;
  const schedule = parseLightSchedule(html, 1, 1);
  assert.equal(schedule.noScheduleToday, true);
  assert.equal(schedule.today.totalTimeOn, 1440);
  assert.equal(schedule.today.totalTimeOff, 0);
  assert.equal(schedule.updatedAt, "Оновлено: 25 грудня 2026 16:00");
});

test("light parser keeps tomorrow's grid separate from today's no-outage notice", async () => {
  const notice = `<div class="gpvinfodetail">На <b>27 грудня 2026 року</b> застосування графіка погодинного відключення електроенергії у Полтавській області не прогнозується.<div>Оновлено: 27 грудня 2026 20:41</div></div>`;
  const grid = await fs.readFile(path.join(__dirname, "fixtures/poe-new-layout.html"), "utf8");
  const response = new PoeResponse(notice + grid);
  const schedule = parseLightSchedule(response, 1, 1);
  assert.equal(schedule.noScheduleToday, true);
  assert.equal(schedule.updatedAt, "Оновлено: 27 грудня 2026 20:41");
  assert.equal(schedule.today.totalTimeOn, 1440);
  assert.equal(schedule.today.totalTimeOff, 0);
  assert.equal(schedule.tomorrow.updatedAt, "Оновлено: 27 жовтня 2026 09:35");
  assert.equal(schedule.tomorrow.totalTimeOff, 270);
  assert.throws(() => parseLightSchedule(response, 6, 2), /missing or invalid/);
});

test("light parser does not hide a malformed schedule table behind a no-schedule notice", () => {
  const html = `<div class="gpvinfodetail"><p>ГПВ не заплановано</p>
    <table><tbody><tr><td>invalid row</td></tr></tbody></table></div>`;
  assert.throws(() => parseLightSchedule(html, 1, 1), /missing or invalid/);
});

test("light reminders include turn-on transitions and reset on a new day", () => {
  const periods = [
    { state: 1, startMin: 0, endMin: 60, time: "00:00 - 01:00" },
    { state: 2, startMin: 60, endMin: 90, time: "01:00 - 01:30" },
    { state: 1, startMin: 90, endMin: 120, time: "01:30 - 02:00" }
  ];
  const state = { today: { timePeriods: periods }, currentMinute: 85, scheduleDate: "2026-10-07" };
  const previousState = { outageReminders: { sentIds: ["2026-10-06:off:60-90"] } };
  const reminder = findPendingOutageReminder({ currentState: state, previousState, thresholdMinutes: 10 });
  assert.equal(reminder.kind, "on");
  assert.equal(reminder.minutesUntilStart, 5);
  assert.equal(reminder.id, "2026-10-07:on:90");
  assert.match(findPendingOutageReminder({ currentState: { ...state, currentMinute: 55 }, previousState, thresholdMinutes: 10 }).id, /^2026-10-07:off:/);
});

test("extending an outage does not repeat its turn-off reminder", () => {
  const state = (endMin, currentMinute) => ({
    today: { timePeriods: [
      { state: 1, startMin: 0, endMin: 840 },
      { state: 2, startMin: 840, endMin, time: `14:00 - ${endMin === 930 ? "15:30" : "16:00"}` }
    ] },
    currentMinute,
    scheduleDate: "2026-10-27"
  });
  const first = findPendingOutageReminder({ currentState: state(930, 830), previousState: null, thresholdMinutes: 10 });
  assert.ok(first);
  const previousState = { outageReminders: { sentIds: [first.id] } };
  assert.equal(findPendingOutageReminder({
    currentState: state(960, 839), previousState, thresholdMinutes: 10
  }), null);
});

test("legacy sent reminder IDs also prevent a repeat after an outage extension", () => {
  const currentState = {
    today: { timePeriods: [
      { state: 1, startMin: 0, endMin: 840 },
      { state: 2, startMin: 840, endMin: 960, time: "14:00 - 16:00" }
    ] },
    currentMinute: 839,
    scheduleDate: "2026-10-27"
  };
  const previousState = { outageReminders: { sentIds: ["2026-10-27:off:840-930"] } };
  assert.equal(findPendingOutageReminder({ currentState, previousState, thresholdMinutes: 10 }), null);
});

test("light reminders include tomorrow's midnight transition", () => {
  const currentState = {
    scheduleDate: "2026-10-06", currentMinute: 1435,
    today: { timePeriods: [{ state: 2, startMin: 1410, endMin: 1440, time: "23:30 - 24:00" }] },
    tomorrow: { timePeriods: [{ state: 1, startMin: 0, endMin: 60, time: "00:00 - 01:00" }] }
  };
  const reminder = findPendingOutageReminder({ currentState, previousState: null, thresholdMinutes: 10 });
  assert.equal(reminder.kind, "on");
  assert.equal(reminder.day, "tomorrow");
  assert.equal(reminder.minutesUntilStart, 5);
  assert.equal(reminder.id, "2026-10-07:on:0");
});

test("an unpublished tomorrow does not trigger a reminder from retained comparison state", () => {
  const currentState = {
    scheduleDate: "2026-10-06", currentMinute: 1435, tomorrowUnpublished: true,
    today: { timePeriods: [{ state: 1, startMin: 0, endMin: 1440 }] },
    tomorrow: { timePeriods: [{ state: 2, startMin: 0, endMin: 60 }] }
  };
  assert.equal(findPendingOutageReminder({ currentState, previousState: null, thresholdMinutes: 10 }), null);
});

test("day comparison follows calendar dates across midnight", () => {
  const allOn = { timePeriods: [{ status: 1, time: "00:00 - 24:00", durationMinutes: 1440 }] };
  const off = { timePeriods: [{ status: 2, time: "00:00 - 24:00", durationMinutes: 1440 }] };
  const previous = { scheduleDate: "2026-10-06", today: off, tomorrow: allOn };
  const current = { scheduleDate: "2026-10-07", today: allOn, tomorrow: off };
  assert.deepEqual(getChangedDays(previous, current), ["tomorrow"]);
  assert.equal(previousScheduleForDay(previous, current, "tomorrow"), null);
});

test("equivalent period order does not trigger a schedule revision", () => {
  const today = { timePeriods: [
    { state: 1, startMin: 0, endMin: 60 }, { state: 2, startMin: 60, endMin: 90 }
  ] };
  const previous = { today, tomorrow: { timePeriods: [] } };
  const current = { today: { timePeriods: [...today.timePeriods].reverse() },
    tomorrow: { timePeriods: [] }, currentMinute: 0 };
  assert.deepEqual(getChangedDays(previous, current), []);
});

test("an unpublished tomorrow keeps its same-date baseline for a later revision", async () => {
  const dir = await createTempDir();
  const config = buildLightConfig(dir, { LIGHT_CURRENT_MINUTE: "0" });
  const schedule = createDefaultState();
  schedule.days.today["2.2"] = Array(48).fill(1);
  schedule.days.tomorrow["2.2"] = Array(48).fill(1);
  schedule.days.tomorrow["2.2"].fill(2, 34, 36);
  const oldHtml = renderPoeHtml(schedule);
  const missingDocument = new JSDOM(oldHtml);
  missingDocument.window.document.querySelectorAll("table")[1].remove();
  const missingHtml = missingDocument.serialize();
  schedule.days.tomorrow["2.2"].fill(2, 34, 37);
  const revisedHtml = renderPoeHtml(schedule);
  const messages = [];
  const run = html => runPluginJob(lightPlugin, {}, { config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, body => messages.push(body.text)) });
  await run(oldHtml);
  messages.length = 0;
  await run(missingHtml);
  assert.deepEqual(messages, []);
  const stored = await readJobState(config.job.stateFilePath, lightPlugin.getStateKey(config));
  assert.equal(stored.state.tomorrow.timePeriods.length > 0, true);
  await run(revisedHtml);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Відключення продовжено/);
  assert.match(messages[0], /Було[^]*Тепер/);
});

test("today ignores past-only cells but keeps the current cell and all of tomorrow", () => {
  const day = cells => ({ timePeriods: cells.map((status, index) => ({
    status, startMin: index * 30, endMin: (index + 1) * 30,
    time: `${String(Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"} - ${String(Math.floor((index + 1) / 2)).padStart(2, "0")}:${(index + 1) % 2 ? "30" : "00"}`,
    durationMinutes: 30
  })) });
  const previous = { scheduleDate: "2026-10-07", today: day([2, 1, 1, 1]), tomorrow: day([1, 1, 1, 1]) };
  const current = { scheduleDate: "2026-10-07", currentMinute: 75, treatYellowAsGreen: true,
    today: day([1, 1, 1, 1]), tomorrow: day([1, 2, 1, 1]) };
  assert.deepEqual(getRelevantChangedDays(previous, current), ["tomorrow"]);
  current.today = day([1, 1, 2, 1]);
  assert.deepEqual(getRelevantChangedDays(previous, current), ["today", "tomorrow"]);
  current.currentMinute = 90;
  assert.deepEqual(getRelevantChangedDays(previous, current), ["tomorrow"]);
});

test("single-queue runner saves a past-only revision without Telegram or Gemini", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([2, 1, 1, 1]);
  const newHtml = createPoeHtml([1, 1, 1, 1]);
  const config = buildLightConfig(dir, { LIGHT_CURRENT_MINUTE: "100", GEMINI_API_KEY: "test-key" });
  const previous = parseLightSchedule(oldHtml, 2, 2);
  await writeJobState(config.job.stateFilePath, lightPlugin.getStateKey(config), previous,
    lightPlugin.getStateFingerprint(previous));
  let telegram = 0;
  let gemini = 0;
  const result = await runPluginJob(lightPlugin, {}, { config, logger: createSilentLogger(),
    fetchImpl: async (url) => {
      if (String(url).includes("api.telegram.org")) telegram++;
      if (String(url).includes("generativelanguage.googleapis.com")) gemini++;
      return createTextResponse(200, newHtml);
    }
  });
  assert.equal(result.notified, false);
  assert.equal(telegram, 0);
  assert.equal(gemini, 0);
  const saved = await readJobState(config.job.stateFilePath, lightPlugin.getStateKey(config));
  assert.equal(saved.state.today.timePeriods[0].status, 1);
});

test("light runner skips notification when selected queue fingerprint is unchanged", async () => {
  const dir = await createTempDir();
  const html = createPoeHtml();
  const config = buildLightConfig(dir);
  const previousState = {
    ...parseLightSchedule(html, config.poe.queue, config.poe.subQueue),
    treatYellowAsGreen: true,
    sourceUrl: config.poe.url,
    responseStatus: 200,
  };

  await writeJobState(
    config.job.stateFilePath,
    lightPlugin.getStateKey(config),
    previousState,
    lightPlugin.getStateFingerprint(previousState)
  );

  let telegramCalls = 0;
  const result = await runPluginJob(lightPlugin, {}, {
    config,
    logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, () => {
      telegramCalls += 1;
    })
  });

  assert.equal(result.changed, false);
  assert.equal(result.notified, false);
  assert.equal(telegramCalls, 0);
});

test("default light mode shows yellow as merged green and ignores yellow-to-green-only changes", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([2, 3, 1, 1]);
  const newHtml = createPoeHtml([2, 1, 1, 1]);
  const config = buildLightConfig(dir);
  const messages = [];
  await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(oldHtml, body => messages.push(body.text))
  });
  assert.match(messages[0], /🟢 00:30–02:00 · світло є/);
  assert.doesNotMatch(messages[0], /🟡/);
  const result = await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(newHtml, body => messages.push(body.text))
  });
  assert.equal(result.notified, false);
  assert.equal(messages.length, 2);
});

test("strict light mode preserves yellow and detects its change to green", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([2, 3, 1, 1]);
  const newHtml = createPoeHtml([2, 1, 1, 1]);
  const config = buildLightConfig(dir, { LIGHT_TREAT_YELLOW_AS_GREEN: "false", LIGHT_CURRENT_MINUTE: "0" });
  const messages = [];
  await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(oldHtml, body => messages.push(body.text))
  });
  assert.match(messages[0], /🟡 00:30–01:00 · можливо є/);
  const result = await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(newHtml, body => messages.push(body.text))
  });
  assert.equal(result.notified, true);
  assert.equal(messages.length, 3);
});

test("changing from strict to green mode does not announce a POE schedule change", async () => {
  const dir = await createTempDir();
  const html = createPoeHtml([2, 3, 1, 1]);
  const strict = buildLightConfig(dir, { LIGHT_TREAT_YELLOW_AS_GREEN: "false" });
  const green = buildLightConfig(dir);
  const messages = [];
  await runPluginJob(lightPlugin, {}, {
    config: strict, logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, body => messages.push(body.text))
  });
  const switched = await runPluginJob(lightPlugin, {}, {
    config: green, logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, body => messages.push(body.text))
  });
  assert.equal(switched.notified, false);
  assert.equal(messages.length, 2);
});

test("default light mode sends a confirmed-on reminder at the yellow start", async () => {
  const dir = await createTempDir();
  const html = createPoeHtml([2, 3, 1, 1]);
  const config = buildLightConfig(dir, {
    LIGHT_CURRENT_MINUTE: "20",
    LIGHT_OUTAGE_REMINDER_BEFORE_MINUTES: "10"
  });
  const previousState = parseLightSchedule(html, 2, 2);
  await writeJobState(config.job.stateFilePath, lightPlugin.getStateKey(config), previousState,
    lightPlugin.getStateFingerprint(previousState));
  const messages = [];
  const result = await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, body => messages.push(body.text))
  });
  assert.equal(result.notified, true);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /🟢 Світло з’явиться через 10 хв/);
  assert.match(messages[0], /00:30–02:00/);
  assert.doesNotMatch(messages[0], /🟡/);
});

test("light runner sends upcoming outage reminder only once", async () => {
  const dir = await createTempDir();
  const html = createPoeHtml([1, 1, 2, 3]);
  const config = buildLightConfig(dir, {
    LIGHT_CURRENT_MINUTE: "55",
    LIGHT_OUTAGE_REMINDER_BEFORE_MINUTES: "10"
  });

  const previousState = {
    ...parseLightSchedule(html, config.poe.queue, config.poe.subQueue, {
      now: new Date("2026-06-30T00:55:00")
    }),
    treatYellowAsGreen: true,
    sourceUrl: config.poe.url,
    currentMinute: 55,
    responseStatus: 200,
  };

  await writeJobState(
    config.job.stateFilePath,
    lightPlugin.getStateKey(config),
    previousState,
    lightPlugin.getStateFingerprint(previousState)
  );

  const telegramMessages = [];
  const firstResult = await runPluginJob(lightPlugin, {}, {
    config,
    logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, (body) => {
      telegramMessages.push(body.text);
    })
  });

  assert.equal(firstResult.changed, false);
  assert.equal(firstResult.notified, true);
  assert.equal(telegramMessages.length, 1);
  assert.match(telegramMessages[0], /🔴 Відключення через 5 хв/);
  assert.match(telegramMessages[0], /01:00–01:30/);
  assert.match(telegramMessages[0], /<blockquote expandable>/);

  const secondResult = await runPluginJob(lightPlugin, {}, {
    config,
    logger: createSilentLogger(),
    fetchImpl: createLightFetch(html, (body) => {
      telegramMessages.push(body.text);
    })
  });

  assert.equal(secondResult.changed, false);
  assert.equal(secondResult.notified, false);
  assert.equal(telegramMessages.length, 1);
});

test("light runner sends Telegram notification when selected queue schedule changes", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([1, 1, 2, 3]);
  const newHtml = createPoeHtml([2, 2, 1, 1]);
  const config = buildLightConfig(dir, { LIGHT_CURRENT_MINUTE: "0" });
  const previousState = {
    ...parseLightSchedule(oldHtml, config.poe.queue, config.poe.subQueue),
    sourceUrl: config.poe.url,
    responseStatus: 200,
  };

  await writeJobState(
    config.job.stateFilePath,
    lightPlugin.getStateKey(config),
    previousState,
    lightPlugin.getStateFingerprint(previousState)
  );

  let telegramBody = null;
  const logger = createMemoryLogger();
  const result = await runPluginJob(lightPlugin, {}, {
    config,
    logger,
    fetchImpl: createLightFetch(newHtml, (body) => {
      telegramBody = body;
    })
  });

  assert.equal(result.changed, true);
  assert.equal(result.notified, true);
  assert.equal(telegramBody.chat_id, "tg-chat");
  assert.match(telegramBody.text, /Змінився графік на сьогодні · черга 2\.2/);
  assert.match(telegramBody.text, /Було/);
  assert.match(telegramBody.text, /Тепер/);
  assert.doesNotMatch(telegramBody.text, /Завтра/);
  assert.match(telegramBody.text, /<blockquote expandable>/);
  assert.equal(logger.entries.some((entry) => entry.message === "Requesting Gemini change summary"), false);
});

test("light runner retries an unsent schedule change on the next run", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([1, 1, 2, 3]);
  const newHtml = createPoeHtml([2, 2, 1, 1]);
  const config = buildLightConfig(dir, { LIGHT_TG_HTTP_MAX_RETRIES: "0", LIGHT_CURRENT_MINUTE: "0" });
  const previousState = parseLightSchedule(oldHtml, 2, 2);
  await writeJobState(config.job.stateFilePath, lightPlugin.getStateKey(config), previousState, lightPlugin.getStateFingerprint(previousState));
  await assert.rejects(runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: async (url, options) => String(url).includes("api.telegram.org")
      ? createTextResponse(500, JSON.stringify({ ok: false }))
      : createLightFetch(newHtml)(url, options)
  }));
  let sent = 0;
  const retry = await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(newHtml, () => { sent += 1; })
  });
  assert.equal(retry.changed, true);
  assert.equal(sent, 1);
});

test("light runner retries only tomorrow when its second day message fails", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([1, 1, 1, 1], [1, 1, 1]);
  const newHtml = createPoeHtml([2, 2, 1, 1], [1, 2, 1]);
  const config = buildLightConfig(dir, { LIGHT_TG_HTTP_MAX_RETRIES: "0", LIGHT_CURRENT_MINUTE: "0" });
  const previousState = parseLightSchedule(oldHtml, 2, 2);
  await writeJobState(config.job.stateFilePath, lightPlugin.getStateKey(config), previousState,
    lightPlugin.getStateFingerprint(previousState));
  const firstMessages = [];
  await assert.rejects(runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: async (url, options) => {
      if (String(url).includes("api.telegram.org")) {
        const message = JSON.parse(options.body);
        firstMessages.push(message.text);
        const failed = firstMessages.length === 2;
        return createTextResponse(failed ? 403 : 200, JSON.stringify({ ok: !failed }));
      }
      return createTextResponse(200, newHtml);
    }
  }));
  assert.equal(firstMessages.length, 2);
  assert.match(firstMessages[0], /сьогодні/);
  assert.match(firstMessages[1], /завтра/);
  const retried = [];
  await runPluginJob(lightPlugin, {}, {
    config, logger: createSilentLogger(),
    fetchImpl: createLightFetch(newHtml, body => retried.push(body.text))
  });
  assert.equal(retried.length, 1);
  assert.match(retried[0], /завтра/);
  assert.doesNotMatch(retried[0], /<b>Сьогодні<\/b>/);
});

test("light runner sends schedule change and outage reminder as separate messages", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([1, 1, 1, 3]);
  const newHtml = createPoeHtml([1, 1, 2, 3]);
  const config = buildLightConfig(dir, {
    LIGHT_CURRENT_MINUTE: "55",
    LIGHT_OUTAGE_REMINDER_BEFORE_MINUTES: "10"
  });
  const previousState = {
    ...parseLightSchedule(oldHtml, config.poe.queue, config.poe.subQueue, {
      now: new Date("2026-06-30T00:55:00")
    }),
    sourceUrl: config.poe.url,
    currentMinute: 55,
    responseStatus: 200,
  };

  await writeJobState(
    config.job.stateFilePath,
    lightPlugin.getStateKey(config),
    previousState,
    lightPlugin.getStateFingerprint(previousState)
  );

  const telegramMessages = [];
  const result = await runPluginJob(lightPlugin, {}, {
    config,
    logger: createSilentLogger(),
    fetchImpl: createLightFetch(newHtml, (body) => {
      telegramMessages.push(body.text);
    })
  });

  assert.equal(result.changed, true);
  assert.equal(result.notified, true);
  assert.equal(telegramMessages.length, 2);
  assert.match(telegramMessages[0], /Було/);
  assert.match(telegramMessages[0], /Тепер/);
  assert.doesNotMatch(telegramMessages[0], /🔴 Відключення через/);
  assert.match(telegramMessages[1], /🔴 Відключення через/);
  assert.doesNotMatch(telegramMessages[1], /Було/);
  assert.doesNotMatch(telegramMessages[1], /Тепер/);
});

test("light runner asks Gemini to explain changed segments when configured", async () => {
  const dir = await createTempDir();
  const oldHtml = createPoeHtml([1, 1, 2, 3]);
  const newHtml = createPoeHtml([2, 2, 1, 1]);
  const config = buildLightConfig(dir, {
    LIGHT_GEMINI_API_KEY: "gemini-key",
    LIGHT_CHANGE_SUMMARY_PROVIDER: "gemini",
    LIGHT_TREAT_YELLOW_AS_GREEN: "false",
    LIGHT_CURRENT_MINUTE: "0",
    LIGHT_GEMINI_RETRY_BASE_DELAY_MS: "100"
  });
  const previousState = {
    ...parseLightSchedule(oldHtml, config.poe.queue, config.poe.subQueue),
    sourceUrl: config.poe.url,
    responseStatus: 200,
  };

  await writeJobState(
    config.job.stateFilePath,
    lightPlugin.getStateKey(config),
    previousState,
    lightPlugin.getStateFingerprint(previousState)
  );

  let geminiBody = null;
  let telegramBody = null;
  const logger = createMemoryLogger();
  const result = await runPluginJob(lightPlugin, {}, {
    config,
    logger,
    fetchImpl: async (url, options = {}) => {
      const urlText = String(url);
      if (urlText.includes("generativelanguage.googleapis.com")) {
        geminiBody = JSON.parse(options.body);
        assert.match(urlText, /models\/gemini-flash-lite-latest:generateContent/);
        assert.match(urlText, /key=gemini-key/);
        return createTextResponse(
          200,
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: "Світло вимикатимуть раніше, але потім буде довший проміжок." }]
                }
              }
            ]
          })
        );
      }

      if (urlText.includes("api.telegram.org")) {
        telegramBody = JSON.parse(options.body);
        return createTextResponse(200, JSON.stringify({ ok: true }));
      }

      return createTextResponse(200, newHtml);
    }
  });

  assert.equal(result.notified, true);
  assert.equal(config.gemini.enabled, true);
  assert.match(geminiBody.contents[0].parts[0].text, /OLD_SCHEDULE:/);
  assert.match(geminiBody.contents[0].parts[0].text, /NEW_SCHEDULE:/);
  assert.match(geminiBody.contents[0].parts[0].text, /OLD_OUTAGES:/);
  assert.match(geminiBody.contents[0].parts[0].text, /NEW_OUTAGES:/);
  assert.match(geminiBody.contents[0].parts[0].text, /CURRENT_MINUTE:\n\d+/);
  assert.match(geminiBody.contents[0].parts[0].text, /"state":1/);
  assert.match(geminiBody.contents[0].parts[0].text, /"startMin":0/);
  assert.match(geminiBody.contents[0].parts[0].text, /"endMin":60/);
  assert.match(geminiBody.contents[0].parts[0].text, /Не показуй state=3 як окрему зміну/);
  assert.match(geminiBody.contents[0].parts[0].text, /Не використовуй слово 'перемикання' у відповіді/);
  assert.match(geminiBody.contents[0].parts[0].text, /Для висновку орієнтуйся насамперед на OLD_OUTAGES і NEW_OUTAGES/);
  assert.doesNotMatch(geminiBody.contents[0].parts[0].text, /statusLabel/);
  assert.match(telegramBody.text, /Світло вимикатимуть раніше/);
  assert.match(telegramBody.text, /Було/);
  assert.match(telegramBody.text, /Тепер/);
  assert.match(telegramBody.text, /Світло вимикатимуть раніше[^]*<blockquote expandable>[^]*Було[^]*Тепер[^]*<\/blockquote>/);
  assert.equal(
    logger.entries.some(
      (entry) =>
        entry.level === "info" &&
        entry.message === "Requesting Gemini change summary" &&
        entry.meta.model === "models/gemini-flash-lite-latest" &&
        entry.meta.previousTodayPeriods === 3 &&
        entry.meta.currentTodayPeriods === 2
    ),
    true
  );
  assert.equal(
    logger.entries.some(
      (entry) =>
        entry.level === "info" &&
        entry.message === "Gemini change summary generated" &&
        entry.meta.model === "models/gemini-flash-lite-latest" &&
        entry.meta.length > 0
    ),
    true
  );
});

test("first publication of tomorrow sends its schedule without a Gemini comparison", async () => {
  const dir = await createTempDir();
  const config = buildLightConfig(dir, { LIGHT_GEMINI_API_KEY: "gemini-key", LIGHT_CHANGE_SUMMARY_PROVIDER: "gemini" });
  const previousState = {
    ...parseLightSchedule(createPoeHtml([1, 1, 2, 3], []), 2, 2),
    sourceUrl: config.poe.url
  };
  await writeJobState(config.job.stateFilePath, lightPlugin.getStateKey(config), previousState,
    lightPlugin.getStateFingerprint(previousState));

  const messages = [];
  let geminiCalls = 0;
  const fetchImpl = async (url, options = {}) => {
    if (String(url).includes("api.telegram.org")) {
      messages.push(JSON.parse(options.body).text);
      return createTextResponse(200, JSON.stringify({ ok: true }));
    }
    if (String(url).includes("generativelanguage.googleapis.com")) {
      geminiCalls += 1;
      return createTextResponse(200, JSON.stringify({ candidates: [{ content: { parts: [{ text: "Зміна" }] } }] }));
    }
    return createTextResponse(200, createPoeHtml([1, 1, 2, 3], [1, 1, 2, 2]));
  };
  await runPluginJob(lightPlugin, {}, { config, logger: createSilentLogger(), fetchImpl });

  assert.equal(geminiCalls, 0);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /З’явився графік на завтра · черга/);
  assert.match(messages[0], /00:00–01:00/);
  assert.doesNotMatch(messages[0], /Було|Стало|Що змінилось|blockquote/);
});

test("light stub mode reads local html and skips POE requests", async () => {
  const dir = await createTempDir();
  const stubPath = path.join(dir, "light-example.html");
  await fs.writeFile(stubPath, createPoeHtml([1, 2, 2, 1]), "utf8");

  const config = buildLightConfig(dir, {
    LIGHT_USE_STUB: "true",
    LIGHT_STUB_FILE: stubPath,
    LIGHT_ALWAYS_SEND_TG_MESSAGE: "true"
  });

  let poeCalls = 0;
  let telegramBody = null;
  const result = await runPluginJob(lightPlugin, {}, {
    config,
    logger: createSilentLogger(),
    fetchImpl: async (url, options = {}) => {
      if (String(url).includes("api.telegram.org")) {
        telegramBody = JSON.parse(options.body);
        return createTextResponse(200, JSON.stringify({ ok: true }));
      }

      poeCalls += 1;
      return createTextResponse(200, "unexpected external response");
    }
  });

  assert.equal(result.notified, true);
  assert.equal(poeCalls, 0);
  assert.equal(telegramBody.chat_id, "tg-chat");
  assert.match(telegramBody.text, /З’явився графік на завтра · черга 2\.2/);
});

test("pin state failures are ERROR logs with the affected state key", async () => {
  const dir = await createTempDir();
  const logger = createMemoryLogger();
  const config = { job: { pinTodaySchedule: true, stateFilePath: dir }, telegram: { chatId: "chat" } };
  const currentState = { scheduleDate: "2026-10-27", today: { timePeriods: [{ status: "off", time: "08:00", durationMinutes: 60 }] } };
  const deps = { logger };
  const stateKey = "light:1.1:chat:chat";
  await lightPlugin.afterTelegramSend({ config, stateKey, currentState,
    notification: { type: "schedule-change:today" }, message: { message_id: 123 }, kind: "text", deps });
  await lightPlugin.syncTodayPin({ config, stateKey, currentState, deps });
  const errors = logger.entries.filter(entry => entry.level === "error");
  assert.equal(errors.length, 1);
  assert.ok(errors.every(entry => entry.meta.stateKey === stateKey && entry.meta.error instanceof Error));
});
