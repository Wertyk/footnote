import { describe, expect, it, vi } from "vitest";
import {
  DRIP,
  type DripLedger,
  dripGas,
  type GasTank,
  ReserveTooLow,
  TransactionReverted,
} from "../../src/index.ts";

describe("dripGas", () => {
  it("снимает резерв по token и сохраняет исходную ошибку при сбое release", async () => {
    const error = new Error("send");
    const balanceOf = vi.fn<GasTank["balanceOf"]>().mockResolvedValue(0n);
    const send = vi.fn<GasTank["send"]>().mockRejectedValue(error);
    const reserve = vi.fn<DripLedger["reserve"]>().mockResolvedValue({ status: "OK", token: "t1" });
    const release = vi.fn<DripLedger["release"]>().mockRejectedValue(new Error("release"));
    const clock = {
      now: vi
        .fn()
        .mockReturnValueOnce(3 * 86_400 - 1)
        .mockReturnValue(3 * 86_400),
    };
    const player = "0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD";
    const lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";

    await expect(
      dripGas(
        {
          tank: { balanceOf, send, ownBalance: async () => 10n ** 18n },
          ledger: { reserve, release, signed: async () => {}, settled: async () => {} },
          clock,
        },
        player,
      ),
    ).rejects.toBe(error);
    expect(balanceOf).toHaveBeenCalledExactlyOnceWith(lower);
    expect(reserve).toHaveBeenCalledExactlyOnceWith(lower, 2, DRIP.dailyLimit, 3 * 86_400 - 1, {
      reserved: DRIP.reservedFor,
      signed: DRIP.signedFor,
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      lower,
      { amountWei: DRIP.amountWei, keepWei: DRIP.keepWei },
      expect.any(Function),
    );
    expect(release).toHaveBeenCalledExactlyOnceWith("t1");
    expect(balanceOf).toHaveBeenCalledBefore(reserve);
    expect(reserve).toHaveBeenCalledBefore(send);
    expect(send).toHaveBeenCalledBefore(release);
  });

  it("ошибки записи в реестр сохраняют результат отправки и тип отказа", async () => {
    const tank: GasTank = {
      balanceOf: async () => 0n,
      ownBalance: async () => 10n ** 18n,
      send: vi.fn<GasTank["send"]>().mockResolvedValue("0x01"),
    };
    const send = vi.mocked(tank.send);
    const settled = vi.fn<DripLedger["settled"]>().mockRejectedValue(new Error("settled"));
    const release = vi.fn<DripLedger["release"]>().mockRejectedValue(new Error("release"));
    const ports = {
      tank,
      clock: { now: () => 100 },
      ledger: {
        reserve: vi.fn<DripLedger["reserve"]>().mockResolvedValue({ status: "OK", token: "t1" }),
        signed: async () => {},
        settled,
        release,
      },
    };
    await expect(dripGas(ports, "0xab")).resolves.toEqual({ status: "SENT", tx: "0x01" });

    const reverted = new TransactionReverted("0x02");
    send.mockRejectedValueOnce(reverted);
    await expect(dripGas(ports, "0xab")).rejects.toBe(reverted);
    expect(settled.mock.calls).toEqual([["t1"], ["t1"]]);
    expect(release).not.toHaveBeenCalled();

    send.mockRejectedValueOnce(new ReserveTooLow());
    await expect(dripGas(ports, "0xab")).resolves.toEqual({ status: "LIMIT" });
    expect(release).toHaveBeenCalledExactlyOnceWith("t1");
  });
});
