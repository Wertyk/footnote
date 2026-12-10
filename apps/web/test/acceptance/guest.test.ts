import { arenaAbi, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { encodeFunctionData, type Hex, parseTransaction, recoverTransactionAddress } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createGuestProvider } from "../../src/adapters/guest.ts";

const commitment = `0x${"cc".repeat(32)}` as const;
const data = encodeFunctionData({ abi: arenaAbi, functionName: "commit", args: [1876042n, commitment] });
const memory = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
};
const setup = (storage = memory(), o: { chainId?: Hex } = {}) => {
  const raw: Hex[] = [];
  const calls: string[] = [];
  const keys: Hex[] = [];
  const provider = createGuestProvider({
    storage,
    clock: { now: () => 1_796_000_000 },
    generateKey: () => {
      const key = generatePrivateKey();
      keys.push(key);
      return key;
    },
    rpc: async ({ method, params }) => {
      calls.push(method);
      switch (method) {
        case "eth_chainId":
          return o.chainId ?? "0x14a34";
        case "eth_getTransactionCount":
          return "0x3";
        case "eth_estimateGas":
          return "0x186a0";
        case "eth_gasPrice":
        case "eth_maxPriorityFeePerGas":
          return "0x64";
        case "eth_getBlockByNumber":
          return { number: "0x1", baseFeePerGas: "0x64", timestamp: "0x1", transactions: [] };
        case "eth_sendRawTransaction":
          raw.push((params as [Hex])[0]);
          return `0x${"11".repeat(32)}`;
        default:
          return "0xproxied";
      }
    },
  });
  return { provider, storage, raw, calls, keys };
};
const request = (p: ReturnType<typeof createGuestProvider>, method: string, params: unknown[] = []) =>
  p.request({ method, params });
const connect = async (s: ReturnType<typeof setup>) => {
  const [address] = (await request(s.provider, "eth_requestAccounts")) as Hex[];
  if (!address) throw new Error("нет адреса");
  return address;
};

describe("тестовый ключ в браузере", () => {
  it("до согласия игрока ключа нет и адреса нет", async () => {
    const s = setup();
    expect(await request(s.provider, "eth_accounts")).toEqual([]);
    expect([s.keys.length, s.storage.map.size]).toEqual([0, 0]);
  });
  it("создаётся один раз и переживает перезагрузку", async () => {
    const s = setup();
    const address = await connect(s);
    expect(address).toBe(privateKeyToAddress(s.keys[0] as Hex));
    expect(await connect(s)).toBe(address);
    const again = setup(s.storage);
    expect(await connect(again)).toBe(address);
    expect(again.keys).toEqual([]);
  });
  it("отключился: адрес скрыт, ключ цел, при возврате тот же адрес", async () => {
    const s = setup();
    const address = await connect(s);
    await request(s.provider, "wallet_revokePermissions", [{ eth_accounts: {} }]);
    expect(await request(s.provider, "eth_accounts")).toEqual([]);
    expect(await connect(s)).toBe(address);
  });
  it("испорченный ключ заменяется новым, а не ломает страницу", async () => {
    const s = setup();
    await connect(s);
    for (const k of s.storage.map.keys()) s.storage.map.set(k, "мусор");
    expect(await connect(setup(s.storage))).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });
  it("хранилище недоступно: ошибка, а не ключ, который потеряется", async () => {
    const storage = {
      ...memory(),
      setItem: () => {
        throw new Error("quota");
      },
    };
    await expect(connect(setup(storage))).rejects.toThrow("quota");
  });
});

describe("подписывает только игру в Base Sepolia", () => {
  it("commit: подписан этим ключом, сеть 84532, сумма 0, данные не изменены", async () => {
    const s = setup();
    const from = await connect(s);
    expect(await request(s.provider, "eth_sendTransaction", [{ from, to: BASE_SEPOLIA.arena, data }])).toBe(
      `0x${"11".repeat(32)}`,
    );
    const serialized = s.raw[0] as Hex;
    const tx = parseTransaction(serialized);
    expect(tx.to?.toLowerCase()).toBe(BASE_SEPOLIA.arena.toLowerCase());
    expect([tx.chainId, tx.data, tx.value ?? 0n, tx.nonce]).toEqual([84532, data, 0n, 3]);
    expect(await recoverTransactionAddress({ serializedTransaction: serialized as never })).toBe(from);
  });
  it("регистрация игрока тоже разрешена", async () => {
    const s = setup();
    const from = await connect(s);
    await request(s.provider, "eth_sendTransaction", [
      { from, to: BASE_SEPOLIA.playerRegistry, data: "0x12345678" },
    ]);
    expect(s.raw).toHaveLength(1);
  });
  const refused: [string, (from: Hex) => Record<string, unknown>][] = [
    ["чужой контракт", (from) => ({ from, to: `0x${"99".repeat(20)}`, data })],
    ["перевод ETH", (from) => ({ from, to: BASE_SEPOLIA.arena, data, value: "0x1" })],
    ["создание контракта", (from) => ({ from, data })],
    ["чужой отправитель", () => ({ from: `0x${"77".repeat(20)}`, to: BASE_SEPOLIA.arena, data })],
    ["другая сеть в запросе", (from) => ({ from, to: BASE_SEPOLIA.arena, data, chainId: "0x2105" })],
  ];
  for (const [name, tx] of refused) {
    it(`${name}: отказ, ничего не подписано`, async () => {
      const s = setup();
      const from = await connect(s);
      await expect(request(s.provider, "eth_sendTransaction", [tx(from)])).rejects.toMatchObject({
        code: 4100,
      });
      expect(s.raw).toEqual([]);
    });
  }
  it("узел чужой сети: отказ до подписи", async () => {
    const s = setup(memory(), { chainId: "0x2105" });
    const from = await connect(s);
    await expect(
      request(s.provider, "eth_sendTransaction", [{ from, to: BASE_SEPOLIA.arena, data }]),
    ).rejects.toThrow(/84532/);
    expect(s.raw).toEqual([]);
  });
  it("игрок отключился: тем же адресом уже не подписывает", async () => {
    const s = setup();
    const from = await connect(s);
    await request(s.provider, "wallet_revokePermissions", [{ eth_accounts: {} }]);
    await expect(
      request(s.provider, "eth_sendTransaction", [{ from, to: BASE_SEPOLIA.arena, data }]),
    ).rejects.toMatchObject({ code: 4100 });
    const reloaded = setup(s.storage);
    await expect(
      request(reloaded.provider, "eth_sendTransaction", [{ from, to: BASE_SEPOLIA.arena, data }]),
    ).rejects.toMatchObject({ code: 4100 });
    expect([...s.raw, ...reloaded.raw]).toEqual([]);
  });
  it("игрок отключился, пока узел готовил транзакцию: не подписывает", async () => {
    const s = setup();
    const from = await connect(s);
    const sending = request(s.provider, "eth_sendTransaction", [{ from, to: BASE_SEPOLIA.arena, data }]);
    while (!s.calls.includes("eth_chainId")) await Promise.resolve();
    await request(s.provider, "wallet_revokePermissions", [{ eth_accounts: {} }]);
    await expect(sending).rejects.toMatchObject({ code: 4100 });
    expect(s.raw).toEqual([]);
  });
  it("пустой запрос это отказ, а не падение", async () => {
    const s = setup();
    await connect(s);
    for (const params of [[], [null], ["0x"]]) {
      await expect(request(s.provider, "eth_sendTransaction", params)).rejects.toMatchObject({ code: 4100 });
    }
  });
  it("одновременные и подряд идущие отправки не повторяют nonce, даже если узел отстаёт", async () => {
    const s = setup();
    const from = await connect(s);
    const tx = { from, to: BASE_SEPOLIA.arena, data };
    await Promise.all([
      request(s.provider, "eth_sendTransaction", [tx]),
      request(s.provider, "eth_sendTransaction", [tx]),
    ]);
    await request(s.provider, "eth_sendTransaction", [tx]);
    expect(s.raw.map((raw) => parseTransaction(raw).nonce)).toEqual([3, 4, 5]);
  });
  for (const method of [
    "eth_sign",
    "eth_signTransaction",
    "eth_signTypedData_v4",
    "eth_sendRawTransaction",
    "wallet_addEthereumChain",
  ]) {
    it(`${method}: не поддерживается`, async () => {
      const s = setup();
      await connect(s);
      await expect(request(s.provider, method, [])).rejects.toMatchObject({ code: 4200 });
      expect(s.calls).not.toContain("eth_sendRawTransaction");
    });
  }
  it("переключение: только Base Sepolia", async () => {
    const s = setup();
    expect(await request(s.provider, "eth_chainId")).toBe("0x14a34");
    await expect(
      request(s.provider, "wallet_switchEthereumChain", [{ chainId: "0x14a34" }]),
    ).resolves.toBeNull();
    await expect(
      request(s.provider, "wallet_switchEthereumChain", [{ chainId: "0x2105" }]),
    ).rejects.toMatchObject({ code: 4902 });
  });
  it("чтение уходит на узел, ключ не появляется ни в ответах, ни в ошибках", async () => {
    const s = setup();
    const from = await connect(s);
    expect(await request(s.provider, "eth_getBalance", [from, "latest"])).toBe("0xproxied");
    const errors: string[] = [];
    for (const [method, params] of [
      ["eth_sendTransaction", [{ from, to: from }]],
      ["eth_sign", [from, "0x"]],
    ] as const) {
      await request(s.provider, method, [...params]).catch((e: unknown) =>
        errors.push(JSON.stringify(e, Object.getOwnPropertyNames(e as object))),
      );
    }
    expect(errors).toHaveLength(2);
    expect(errors.join()).not.toContain((s.keys[0] as string).slice(2));
  });
});
