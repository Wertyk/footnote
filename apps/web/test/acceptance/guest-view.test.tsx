import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ArenaView } from "../../src/view/ArenaView.tsx";
import { StatsView } from "../../src/view/StatsView.tsx";

const noop = () => {};
const view = (guest: (() => void) | undefined) =>
  renderToStaticMarkup(
    createElement(ArenaView, {
      cik: 1876042,
      note: "",
      onCompany: noop,
      onNote: noop,
      onExample: noop,
      onSubmit: noop,
      action: guest ? "Play now" : "Submit note",
      blocked: false,
      busy: false,
      submitDisabled: false,
      stage: undefined,
      error: undefined,
      walletOptions: [],
      selectedWallet: "",
      onWallet: noop,
      onBrowserWallet: guest,
      onPasskey: guest,
      guestNotice: guest !== undefined,
      children: null,
    }),
  );

it("главная кнопка без кошелька, другие способы рядом, предупреждение о тестовом ключе", () => {
  const out = view(noop);
  expect(out).toContain("Play now");
  expect(out).toMatch(/connect a wallet/i);
  expect(out).toMatch(/passkey/i);
  expect(out).toMatch(/test key/i);
  expect(out).toMatch(/never send real funds/i);
});
it("подключён: предупреждения и лишних способов нет", () => {
  const out = view(undefined);
  expect(out).not.toMatch(/never send real funds|connect a wallet|passkey/i);
});
it("статистика не выдаёт адреса за людей", () => {
  const out = renderToStaticMarkup(
    createElement(StatsView, {
      stats: {
        attempts: 3,
        excluded: 0,
        players: 3,
        verifiedPlayers: 1,
        outcomes: {
          fooled: 3,
          unproven: 0,
          rightWrongEvidence: 0,
          stoppedByProfit: 0,
          proven: 0,
          passed: 0,
          direct: 0,
          void: 0,
          pending: 0,
        },
        fooledByMask: { 0: 3, 1: 0, 3: 0 },
        reasons: {},
      },
      registrations: 1,
      block: 1n,
    }),
  );
  expect(out).toMatch(/player addresses/i);
  expect(out).toMatch(/one person can hold several addresses/i);
});
