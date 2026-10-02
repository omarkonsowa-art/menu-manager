import { describe, expect, it } from "vitest";
import { ActiveClock } from "./active-clock";

const S = 1000;

describe("engaged time", () => {
  it("counts visible time while the guest keeps interacting", () => {
    const c = new ActiveClock(0);
    for (let t = 10 * S; t <= 60 * S; t += 10 * S) c.input(t);
    expect(c.take(60 * S)).toBe(60 * S);
  });

  it("stops 30 s after the last input and never credits the idle time", () => {
    const c = new ActiveClock(0);
    expect(c.take(3 * 60 * S)).toBe(30 * S);
    expect(c.take(10 * 60 * S)).toBe(0);
  });

  it("counts nothing while the page is hidden, however long", () => {
    const c = new ActiveClock(0);
    c.input(5 * S);
    c.setVisible(false, 5 * S);
    expect(c.take(5 * 60 * S)).toBe(5 * S);
    c.setVisible(true, 5 * 60 * S);
    expect(c.take(5 * 60 * S + 10 * S)).toBe(10 * S);
  });

  it("does not double count across takes", () => {
    const c = new ActiveClock(0);
    c.input(10 * S);
    expect(c.take(15 * S)).toBe(15 * S);
    c.input(20 * S);
    expect(c.take(30 * S)).toBe(15 * S);
  });
});
