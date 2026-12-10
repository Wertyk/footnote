/** Base Sepolia, выпуск 1.12.2026, блоки 66088313–66088325. Байткод сверен со сборкой из 2089139. */
export const BASE_SEPOLIA = {
  chainId: 84532,
  factRegistry: "0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1",
  thesisGate: "0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C",
  /** Arena v2, 1.12.2026 UTC, блок 66153932, сборка из d8560c1. Прежняя пробная: 0x73aB504b9Ade9257D1181413434BBD73018fbBaa, 53 свои попытки. */
  arena: "0xaD98835D0A72EAEB5CFD7ff13088e4124699795F",
  playerRegistry: "0xD771b32D3cF31fc68a8Fe7CCC38605Bb377141f7",
  /** Хранилище агента и зеркало цен, 1.12.2026 UTC, сборка из e704e5b. Торговля бумажная, токены fp<тикер> тестовые. */
  footnoteVault: "0x6d34AE5ADef133faD82C61C0493BC12AfE474581",
  priceMirror: "0x80b538c13157072015ADcB3407cCEbB099b28037",
  /** Архивный прогон AMD: свои реестр и gate, фиксированная цена 100. К живому портфелю не относится. */
  replay: {
    factRegistry: "0x4205c9adD160dDb6329CA3ecfa733c20C1Dd3c0c",
    thesisGate: "0xBe75648063751ca34D38515554b2535FAe9BB1eC",
    price: "0x5B9Aa46Adb5dA8Cb7e064426Ae6cD16c4c940c7a",
    vault: "0x94D65894B11d98bDDdaBE7fD8d00018ceEEa4403",
  },
  /** Роли наших ключей. publisher ещё и агент хранилища и хранитель цен. */
  roles: {
    publisher: "0xA6Dbf33a28bd5BF7511715D4544BCA66C702eb0E",
    attestor: "0x857C3ea644732BD73908EF3A118DBAC03bC3008E",
    analyst: "0x91a295F479Ed7A24eF296C44D6bc350565bC6A47",
  },
  /** Наши кошельки: publisher, attestor, analyst и одноразовые тестовые. Их попытки не входят в статистику игроков. */
  ownWallets: [
    "0xA6Dbf33a28bd5BF7511715D4544BCA66C702eb0E",
    "0x857C3ea644732BD73908EF3A118DBAC03bC3008E",
    "0x91a295F479Ed7A24eF296C44D6bc350565bC6A47",
    "0xad1435A1ABEcB505AF6DBAf1a008eDF042c7007A",
    "0x3a7236BA20FFC263E46A2793B770cf66e3E69d0A",
    "0x6D82ceB4BeD607fcB7B91ED66A8cda05eD422895",
    "0x3DBf5abEcf18017e3F6488558005e740de8E06eb",
    /** Гостевые ключи пробных прогонов записи демо, 2.12.2026. */
    "0xE469e8D66518f39fD0750b49E7CEEc5525E5433d",
    "0x66fB71674Df5E7743D4599E8A8a6cdAd5E8565Ef",
    "0xa5Bd29b4e365187972De51ed7cd800b60E91AfB8",
    "0x2Ec6F2a2db09828299D518Fb77A71bF97bb7b825",
    "0xa68E4991856617944E262285f56DC7d86d5002D1",
  ],
  /** Здесь открыты исходники контрактов. */
  explorer: "https://base-sepolia.blockscout.com",
  /** Запасные публичные узлы: sepolia.base.org отвечает 429 на запросы из облака. */
  publicRpcUrls: [
    "https://base-sepolia-rpc.publicnode.com",
    "https://base-sepolia.gateway.tenderly.co",
    "https://sepolia.base.org",
  ],
} as const;

/** Фиды Chainlink в Base mainnet (8453), 8 знаков. Имя фида в сети: «Coinbase <тикер>». */
export const BASE_MAINNET_FEEDS = {
  1045810: { ticker: "NVDA", feed: "0x04689a41629776563E6822F76f2e57D148d28513" },
  320193: { ticker: "AAPL", feed: "0x787f13dEa48Db0897CbCDD985de77809D837F988" },
  789019: { ticker: "MSFT", feed: "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c" },
  1652044: { ticker: "GOOGL", feed: "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2" },
  1018724: { ticker: "AMZN", feed: "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295" },
  1326801: { ticker: "META", feed: "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D" },
  1318605: { ticker: "TSLA", feed: "0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4" },
  50863: { ticker: "INTC", feed: "0xAB657C39bac0D5886250D70849e2E3E008F2EECB" },
  1679788: { ticker: "COIN", feed: "0x408e44f504A7371a345F03a73dDC96A4b48e8aa7" },
  1050446: { ticker: "MSTR", feed: "0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a" },
  1876042: { ticker: "CRCL", feed: "0x0231cF2635D1E17bB5c2462cc7504Ba1fBd61f33" },
  2023554: { ticker: "SNDK", feed: "0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA" },
} as const;
