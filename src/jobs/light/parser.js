"use strict";

const { parse } = require("parse5");
const { scanPoeSchedule } = require("./poeFastScan");

const children = node => node?.childNodes || [];
const classes = node => node?.attrs?.find(attribute => attribute.name === "class")?.value.split(/\s+/) || [];

function descendants(node, predicate) {
  const matches = [];
  for (const child of children(node)) {
    if (predicate(child)) matches.push(child);
    matches.push(...descendants(child, predicate));
  }
  return matches;
}

function closest(node, predicate) {
  for (let current = node; current; current = current.parentNode) {
    if (predicate(current)) return current;
  }
  return null;
}

function textContent(node) {
  return node?.nodeName === "#text" ? node.value : children(node).map(textContent).join("");
}

const STATUS = Object.freeze({
  turnedOn: 1,
  turnedOff: 2,
  maybeTurnedOn: 3
});

const STATUS_LABELS = Object.freeze({
  [STATUS.turnedOn]: "світло є",
  [STATUS.turnedOff]: "світла немає",
  [STATUS.maybeTurnedOn]: "можливо є"
});

class PoeResponse {
  constructor(data) {
    this.$data = data;
    this.fastScan = scanPoeSchedule(data);
    if (!this.fastScan) this.parseDom();
  }

  parseDom() {
    this.dom = parse(this.$data);
    const details = descendants(this.dom, node => classes(node).includes("gpvinfodetail"));
    this.todayDetails = details[0];
    this.tables = descendants(this.dom, node => node.tagName === "tbody")
      .filter(body => !closest(body, node => node.tagName === "table" && classes(node).includes("gpv-vtable")));
    // A notice occupies the first day even when only the second day has a grid.
    const tomorrowOnly = details[1] && closest(this.tables[0], node => node === details[1]);
    this.noScheduleToday = (!this.tables[0] || Boolean(tomorrowOnly)) &&
      hasExplicitNoScheduleNotice(this.todayDetails || this.dom);
    if (this.noScheduleToday && tomorrowOnly) {
      this.tables.unshift(null);
    }
  }

  get todayTable() {
    return this.getTable();
  }

  get tomorrowTable() {
    return this.getTable(1);
  }

  getTable(index = 0) {
    if (!this.dom) this.parseDom();
    return this.tables[index] || null;
  }

  get updatedAt() {
    if (this.fastScan) return this.fastScan.days[0].updatedAt;
    return this.updatedAtIn(this.todayDetails);
  }

  updatedAtForTable(table) {
    return this.updatedAtIn(closest(table, node => classes(node).includes("gpvinfodetail"))) || this.updatedAt;
  }

  updatedAtIn(details) {
    const lastElement = children(details).filter(node => node.tagName).at(-1);
    if (!lastElement) {
      return null;
    }

    return textContent(lastElement).trim() || null;
  }
}

class Parser {
  constructor(table, queue = 0, subQueue = 0, options = {}) {
    this.queue = queue;
    this.subQueue = subQueue;
    this.now = options.now || new Date();
    this.states = options.states;
    if (this.states) return;
    const index = (this.queue - 1) * 2 + (this.subQueue - 1);
    this.table = table;
    const row = table ? descendants(table, node => node.tagName === "tr")[index] : null;
    this.elements = row ? descendants(row, node => node.tagName === "td") : [];
  }

  get segments() {
    const labelCells = closest(this.table, node => node.tagName === "table" && classes(node).includes("gpv-table"))
      ? 1 : (this.subQueue === 1 ? 2 : 1);
    const array = this.states || Array.from(this.elements)
      .slice(labelCells)
      .map((element) =>
        Number(
          classes(element).map((className) => className.match(/^(?:light_|gpv-s)([123])$/)).find(Boolean)?.[1]
        )
      );
    const result = [];
    let currentValue = array[0];
    let count = 0;

    array.forEach((value) => {
      if (value === currentValue) {
        count += 1;
      } else {
        result.push([currentValue, count]);
        currentValue = value;
        count = 1;
      }
    });

    if (currentValue) {
      result.push([currentValue, count]);
    }

    return result;
  }

  get timePeriods() {
    const result = [];
    let start = 0;

    this.segments.forEach(([value, count]) => {
      const end = start + count * 30;
      const startHour = Math.floor(start / 60).toString().padStart(2, "0");
      const startMinute = (start % 60).toString().padStart(2, "0");
      const endHour = Math.floor(end / 60).toString().padStart(2, "0");
      const endMinute = (end % 60).toString().padStart(2, "0");

      result.push({
        status: value,
        state: value,
        startMin: start,
        endMin: end,
        statusLabel: STATUS_LABELS[value] || "невідомо",
        time: `${startHour}:${startMinute} - ${endHour}:${endMinute}`,
        current: this.isCurrentPeriod([startHour, startMinute], [endHour, endMinute]),
        durationMinutes: count * 30
      });
      start = end;
    });

    return result;
  }

  get totalTimeOn() {
    return this.timePeriods
      .filter(({ status }) => [STATUS.turnedOn, STATUS.maybeTurnedOn].includes(status))
      .reduce((acc, { durationMinutes }) => acc + durationMinutes, 0);
  }

  get totalTimeOff() {
    return this.timePeriods
      .filter(({ status }) => status === STATUS.turnedOff)
      .reduce((acc, { durationMinutes }) => acc + durationMinutes, 0);
  }

  isCurrentPeriod(start, end) {
    const currentMinutes = this.now.getHours() * 60 + this.now.getMinutes();
    const times = [start, end].map((time) => {
      const [hour, minute] = time;
      return Number(hour) * 60 + Number(minute);
    });
    return currentMinutes >= times[0] && currentMinutes < times[1];
  }
}

function prettyTime(minutes) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

function hasExplicitNoScheduleNotice(section) {
  if (descendants(section, node => node.tagName === "table").length) return false;
  const text = textContent(section).replace(/\s+/g, " ").toLowerCase();
  return /(?:гпв|графік|відключенн)/u.test(text) &&
    /(?:не\s+(?:запланован|запроваджен|застосов|передбачен|прогнозується)\w*|відсутн\w*|немає)/u.test(text);
}

function allDayLight() {
  return {
    timePeriods: [{
      status: STATUS.turnedOn,
      state: STATUS.turnedOn,
      startMin: 0,
      endMin: 1440,
      statusLabel: STATUS_LABELS[STATUS.turnedOn],
      time: "00:00 - 24:00",
      current: true,
      durationMinutes: 1440
    }],
    totalTimeOn: 1440,
    totalTimeOff: 0
  };
}

function parseLightSchedule(html, queue, subQueue, options = {}) {
  const response = html instanceof PoeResponse ? html : new PoeResponse(html);
  if (response.fastScan) {
    const index = (queue - 1) * 2 + (subQueue - 1);
    const [today, tomorrow] = response.fastScan.days;
    const states = today.rows[index]?.states;
    if (!states) throw new Error(`POE schedule row ${queue}.${subQueue} is missing or invalid`);
    const schedule = values => {
      const parser = new Parser(null, queue, subQueue, { ...options, states: values });
      return {
        timePeriods: parser.timePeriods,
        totalTimeOn: parser.totalTimeOn,
        totalTimeOff: parser.totalTimeOff
      };
    };
    return {
      queue, subQueue, updatedAt: today.updatedAt,
      today: schedule(states),
      tomorrow: { updatedAt: tomorrow?.updatedAt || today.updatedAt,
        ...schedule(tomorrow?.rows[index]?.states || []) }
    };
  }
  const todayParser = new Parser(response.todayTable, queue, subQueue, options);
  const tomorrowParser = new Parser(response.tomorrowTable, queue, subQueue, options);

  const { noScheduleToday } = response;
  const requiredParser = noScheduleToday ? tomorrowParser : todayParser;
  const hasSchedule = requiredParser.elements.some((cell) =>
    classes(cell).some((name) => /^(?:light_|gpv-s)[123]$/.test(name))
  );
  if (!hasSchedule && !(noScheduleToday && !response.tomorrowTable)) {
    throw new Error(`POE schedule row ${queue}.${subQueue} is missing or invalid`);
  }

  return {
    queue,
    subQueue,
    updatedAt: response.updatedAt,
    ...(noScheduleToday && { noScheduleToday: true }),
    today: noScheduleToday ? allDayLight() : {
      timePeriods: todayParser.timePeriods,
      totalTimeOn: todayParser.totalTimeOn,
      totalTimeOff: todayParser.totalTimeOff
    },
    tomorrow: {
      updatedAt: response.updatedAtForTable(response.tomorrowTable),
      timePeriods: tomorrowParser.timePeriods,
      totalTimeOn: tomorrowParser.totalTimeOn,
      totalTimeOff: tomorrowParser.totalTimeOff
    }
  };
}

module.exports = {
  Parser,
  PoeResponse,
  STATUS,
  STATUS_LABELS,
  parseLightSchedule,
  prettyTime
};
