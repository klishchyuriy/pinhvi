import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reminderDueAt, formatKyivDateTime, formatKyivDate, monthsBefore, isWorkingTime, formatDuration,
} from '../src/kyiv-time.js';

const at = (iso) => Date.parse(iso);
const due = (iso) => new Date(reminderDueAt(at(iso))).toISOString();
const utc = (iso) => new Date(at(iso)).toISOString();

// 2026-12-04 — п'ятниця, 12-05 — субота, 12-07 — понеділок. Узимку Київ = UTC+2, улітку UTC+3.

test('заявка в робочий час — нагадування через 2 години', () => {
  assert.equal(due('2026-12-07T10:00:00+02:00'), utc('2026-12-07T12:00:00+02:00'));
  assert.equal(due('2026-12-07T17:00:00+02:00'), utc('2026-12-07T19:00:00+02:00'));
  assert.equal(due('2026-07-01T10:15:00+03:00'), utc('2026-07-01T12:15:00+03:00'));
});

test('2 робочі години переходять на наступний робочий день', () => {
  assert.equal(due('2026-12-07T18:00:00+02:00'), utc('2026-12-08T09:00:00+02:00'));
  assert.equal(due('2026-12-04T18:30:00+02:00'), utc('2026-12-07T09:30:00+02:00'));
});

test('ввечері, вночі й на вихідних — о 9:00 найближчого робочого дня', () => {
  assert.equal(due('2026-12-07T19:00:00+02:00'), utc('2026-12-08T09:00:00+02:00'));
  assert.equal(due('2026-12-04T20:00:00+02:00'), utc('2026-12-07T09:00:00+02:00'));
  assert.equal(due('2026-12-05T12:00:00+02:00'), utc('2026-12-07T09:00:00+02:00'));
  assert.equal(due('2026-12-06T23:59:00+02:00'), utc('2026-12-07T09:00:00+02:00'));
  assert.equal(due('2026-12-07T07:00:00+02:00'), utc('2026-12-07T09:00:00+02:00'));
  assert.equal(due('2026-12-08T02:00:00+02:00'), utc('2026-12-08T09:00:00+02:00'));
});

test('перехід на зимовий час (25 жовтня 2026) враховано', () => {
  // п'ятниця 23.10 ще літній час, понеділок 26.10 — уже зимовий
  assert.equal(due('2026-10-23T20:00:00+03:00'), utc('2026-10-26T09:00:00+02:00'));
  assert.equal(due('2026-10-23T18:00:00+03:00'), utc('2026-10-26T09:00:00+02:00'));
  // перехід на літній: неділя 29.03.2026
  assert.equal(due('2026-03-28T10:00:00+02:00'), utc('2026-03-30T09:00:00+03:00'));
});

test('робочий час', () => {
  assert.equal(isWorkingTime(at('2026-12-07T08:00:00+02:00')), true);
  assert.equal(isWorkingTime(at('2026-12-07T18:59:00+02:00')), true);
  assert.equal(isWorkingTime(at('2026-12-07T19:00:00+02:00')), false);
  assert.equal(isWorkingTime(at('2026-12-05T10:00:00+02:00')), false);
});

test('дати українською за київським часом', () => {
  assert.equal(formatKyivDateTime(at('2026-12-05T12:32:00Z')), '5 грудня о 14:32');
  assert.equal(formatKyivDateTime(at('2026-07-01T06:05:00Z')), '1 липня о 9:05');
  assert.equal(formatKyivDate(at('2026-12-31T23:30:00Z')), '1 січня 2027');
});

test('12 місяців тому', () => {
  assert.equal(new Date(monthsBefore(at('2026-12-05T10:00:00Z'), 12)).toISOString(), '2025-12-05T10:00:00.000Z');
  assert.equal(new Date(monthsBefore(at('2028-02-29T10:00:00Z'), 12)).toISOString(), '2027-02-28T10:00:00.000Z');
});

test('тривалість', () => {
  assert.equal(formatDuration(20 * 60000), '20 хв');
  assert.equal(formatDuration(130 * 60000), '2 год 10 хв');
  assert.equal(formatDuration(120 * 60000), '2 год');
});
