// Official 1.0.1 / 1.0.2 plugin files and the upstream user API adapter.
// SHA-256 of their UTF-8 source with LF line endings.
const legacyPluginHashes = <String, Set<String>>{
  'node_modules/@ondra/cordis-plugin-ondra-asr/lib/cloud.js': {
    '26a981119b8358067e2e12df62942b585aa0534ff522dbf5496f25d1e1e24676',
    '985d2131b22ca266ffe207a12f120bf0cccc174cd6d59daf21edd294b1b9116a',
  },
  'node_modules/@ondra/cordis-plugin-ondra-asr/lib/index.js': {
    '4686c4ccad59c45fed27c2e48529ce00c1b87acf74ec2f34b32b113133c233e2',
  },
  'node_modules/@ondra/cordis-plugin-ondra-asr/lib/service.js': {
    'b2dfa31bc9f88f3e4cc01d9acee93bfeeed17834c7cffbd08e9d35fff59c02a0',
    'bb4a4935402f29d8ffe52d7c1dc1cf931fbe1611d48d2a27c33433d2f75b168e',
  },
  'node_modules/@ondra/cordis-plugin-ondra-asr/lib/transport.js': {
    'f3bd32a934a3de57d41e92c7bcbafacf57f0a67dee28de3a88fa5aa20baa5c7c',
  },
  'node_modules/@ondra/cordis-plugin-ondra-boot-settle/lib/index.js': {
    'd08c556d7b25479973d2667f02e269d7d30c166d6f92fde2e29d316df9de500d',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-core/lib/event.js': {
    '8fbddabcc6de28c6f6849d6b582a60399edd38fceddf6fb450ea1befb8eb3410',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-core/lib/service.js': {
    '6d298c40b09a982ce9127123bc8f858252a1ddad34b9e1a5f499f2353ca4174a',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-dingtalk/lib/index.js': {
    '97c93f927433c02535a2ea6aa7915ce7cfb007cff1ecd43e09048d569cb1558a',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-feishu/lib/index.js': {
    '40d72c367797bc91d465dfd10ec0633abc7554bcee9c5ccf32aef72b592dfa08',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-qq/lib/index.js': {
    '3d688b00d06fe3a63012c46d5c6bb0deb22e434d69ffada628d6d05662b12749',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-wechat-claw/lib/index.js': {
    '0b7257cace78125371e4f364dd3606073a4068def7fe0437d20885649100ef9f',
  },
  'node_modules/@ondra/cordis-plugin-ondra-bot-wecom/lib/index.js': {
    '0ba47de8df201f4f8968a1d4562138247eedd701e281560a693b0d654e7e70fa',
  },
  'node_modules/@ondra/cordis-plugin-ondra-computer-use/lib/index.js': {
    '70dbe7716cd0eb486dd5d64f515cab10873d3781de2a19951b2120ebdf817755',
  },
  'node_modules/@ondra/cordis-plugin-ondra-computer-use/lib/service.js': {
    '598e44984b8508f318318210432224067642140888a9faed964ab68459fa3ae1',
  },
  'node_modules/@ondra/cordis-plugin-ondra-computer-use/lib/types.js': {
    '3e256e2ae13e4deab2b0bf3fd33eb38b4f55f17272752ca8c7ac161c21802165',
  },
  'node_modules/@ondra/cordis-plugin-ondra-desktop-mcp/lib/index.js': {
    'ee5f86ba8de4a63b0406fdfdba9f0c73ee5ccec9050989a1cab282e9cd17431e',
  },
  'node_modules/@ondra/cordis-plugin-ondra-desktop-mcp/lib/service.js': {
    'b50049489e8abf3ffb67a5f4be7a170ca4e86ad0bb09c5e8d3612c245031a529',
  },
  'node_modules/@ondra/cordis-plugin-ondra-desktop-mcp/lib/transport.js': {
    'a82799830a50b2939fade3262fdd57a5470af6f3bc7a542574c05a22dbd70f44',
  },
  'node_modules/@ondra/cordis-plugin-ondra-dialogue/lib/index.js': {
    '19956cf55c737b0c96d1bfd47b6c23371be803bc8edc59284518cc2c3947ff83',
    '1e50ad1a6b2a68c91fa25da832cfa086bf6f0d1488f32523306da0ebd8d3b26e',
  },
  'node_modules/@ondra/cordis-plugin-ondra-dialogue/lib/service.js': {
    '350b53b561d5e38e4434a342a52574c23e0c8ac63730977763174e96451c467f',
    'f50527579af1b934cd0fdf55b0375676b4e63fa44cb56e2e14dbb87bdcc17750',
  },
  'node_modules/@ondra/cordis-plugin-ondra-emotion-express/lib/index.js': {
    '4997b84d03b80c69ac040b2c36ba50c605c158254557901b422f3978be41f045',
  },
  'node_modules/@ondra/cordis-plugin-ondra-filter-chain/lib/agent-stream.js': {
    '58cef8c16ba79092e28efc077005e6b5c90b505dc1f3b729766b31d7d72047c0',
  },
  'node_modules/@ondra/cordis-plugin-ondra-first-meet/lib/index.js': {
    '1dcee1e8c56c7ba73619bb09c6097580c328c708b9d10dcd861bcf9bfc612e17',
  },
  'node_modules/@ondra/cordis-plugin-ondra-first-meet/lib/progress.js': {
    '2e2cb4160db9a7658773be28dad1897961d4803c899016c5fa464be79ed60687',
  },
  'node_modules/@ondra/cordis-plugin-ondra-first-meet/lib/service.js': {
    '585fe80b6bc96b48f97448f656b9206b65999071b32300377e70581e03c99ef7',
  },
  'node_modules/@ondra/cordis-plugin-ondra-first-meet/lib/store.js': {
    'db5d2a19e2d3afd6f0eb4f4596ce8f69f7af8ac4bed3a061027e08d6fa7fc575',
  },
  'node_modules/@ondra/cordis-plugin-ondra-first-meet/lib/types.js': {
    'ab33b806da2f2cb377a966ca79f25e2af7e164a214a47e723f8500b1b5f1d467',
  },
  'node_modules/@ondra/cordis-plugin-ondra-forget-right/lib/service.js': {
    '2f6d59fb7cd5243eda52d9c72a717601a74ade4e9a17a263fc590385f96e5aec',
    '3ed0d03e5c281e801c177ba5f006a31980bed5427831d2a428d7e433f6cf9e7e',
  },
  'node_modules/@ondra/cordis-plugin-ondra-install-doctor/lib/index.js': {
    'b9471a64ef100e59817212c01d378de818f64f3a85b68db3206883e7a99a8e70',
  },
  'node_modules/@ondra/cordis-plugin-ondra-install-doctor/lib/source.js': {
    '23347fdeb4ef3103f6984531fea26b31cf5b14de147ad49922d59781b151b4c1',
    '81aea2dfc0209cf11f66d8b7b2c8d62cd564f1d965d4795ee00b01866cb50f10',
  },
  'node_modules/@ondra/cordis-plugin-ondra-lexicon/lib/index.js': {
    'b31a039ee694c6808c5446793a06f6a15367932759949282694538f88c34d0c2',
  },
  'node_modules/@ondra/cordis-plugin-ondra-lexicon/lib/service.js': {
    'b4a89d24b03069b8badf44863fd3479957c0c6ec88781073204f65b54a439ad9',
  },
  'node_modules/@ondra/cordis-plugin-ondra-lexicon/lib/shape.js': {
    'c45aeaf121160bddad85ac50fa89ed67e540af1b4411965558c9a0ba742ecc6d',
  },
  'node_modules/@ondra/cordis-plugin-ondra-live/lib/branches/lunar-js.js': {
    '9f5c80479066b3132cf6b8fe31cefdc51b499014a515d3e1ff09289021fb3fee',
  },
  'node_modules/@ondra/cordis-plugin-ondra-magpie/lib/user-api.js': {
    '96b1eb342acc1682ac5c98897931f46b5977f6910110e902b26d94f34198c985',
  },
  'node_modules/@ondra/cordis-plugin-ondra-magpie-llamacpp/lib/index.js': {
    '2d431e609420b8fe6a678ae1d45672196dc6dbf7a48146e565aef8daad94e5ac',
  },
  'node_modules/@ondra/cordis-plugin-ondra-magpie-llamacpp/lib/service.js': {
    '56df7dfea83e48b1f113f4b237950fbeeb8f46f20a2c9dd672f6ac28f3dd9614',
  },
  'node_modules/@ondra/cordis-plugin-ondra-magpie-llamacpp/lib/settings.js': {
    '8d5ef729fec47d2a602bfcd0a180cd3c063dc1a9e595522c1c456216cd410f04',
  },
  'node_modules/@ondra/cordis-plugin-ondra-magpie/lib/index.js': {
    '6752a930a938661bf5c35d20ffb951e266da927e21e84ab715e63cea6a5837d7',
  },
  'node_modules/@ondra/cordis-plugin-ondra-magpie/lib/service.js': {
    '80008bc79cc4f5d10aa2942a62e9df618ce328ddfce6a632a2b5fcbf0556c427',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/fts.js': {
    '45a25efc8059748a2722a8c9e1fb63d9769fa8d375b759b7f2fbd4e4b875bd32',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/index.js': {
    '6e87ef45f516ef8844d4e24418ab9b8ca659f8a57a23e03595bc70bd60f5856c',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/repository.js': {
    '4b96d920f519b1048e59184971d1d1f6561bb428acd83d6ac950bd1657fb33cd',
    'c7baf792d4802a34713f41af7aa2b4e38f46956294d43ec10055941de28ee8d3',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/schema.js': {
    '7c264953d6ca515c7ff3d701e1662269525302b5b22d2164f9fe9f98eb03d2f2',
    '90e7da2876d25c0902a2318d362271fa78e8c29fa7294fa8944d8b0283c599a6',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-intake/lib/index.js': {
    '1d858f36b0af7d32afe3600ad16a5b7d6cfcc67b1b3dfaeb49e230d5c901fbe7',
    'fb85eb4cbe14c79f3fc00f261845ef42ac759ee614ebfe646de9a5eb7f9a0ccb',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-prospective/lib/service.js': {
    '2bd8b9e6c92efdad6424919ff968bd9eca1395169408eb0e7d0d0504f11b023b',
    'dd398a4b9966065f62b4a992bf3815ab5fb9a5d6e27bd4d0f0eb0bdc617d61d8',
  },
  'node_modules/@ondra/cordis-plugin-ondra-memory-recall/lib/explain_tool.js': {
    '0094740e3de35ba6f761f9b04877caaa22cfb9522f1ecaa8cbd3c966f26d1372',
    '22a0430418cb4f1a6a6b19337cc3f96d90bb06aae8a2ba2e4c036e513cdda450',
  },
  'node_modules/@ondra/cordis-plugin-ondra-persona-assemble/lib/index.js': {
    '096451a0f583da5203af86bac5f98325c99b0b20c6c029e8708dabda36dd9c52',
    '6e9b61754de90b055906780bbd46d8d816d427e6ec0e71ed043fb6bb23697072',
  },
  'node_modules/@ondra/cordis-plugin-ondra-persona-core/lib/persona_text_tool.js': {
    '664810314deade8e8afb65b9a1dda53d303e9fa521f8435524125b8d122e86a8',
    '791367bffb8e558e50da7ba8d4a8f242b04897888cbc41796ee0624ffe417e84',
  },
  'node_modules/@ondra/cordis-plugin-ondra-privacy/lib/egress.js': {
    '5957dd99a4a748f9cf0f9d134f3e80dda7354de709ad62918bf917d6ca44cee7',
    '6ba87eb23673cdd8c216d2274bcb1d5acb95ac7ffa99b9afac60434e394049f4',
  },
  'node_modules/@ondra/cordis-plugin-ondra-proactive-gate/lib/service.js': {
    '1f66f0acc64b54c94bc3237d6947ceb27eee8c007d0cfe28d1e7adbffefcc06c',
    'c0bc6d48dbc9a5aae84b7630225c04e7e27588b0d196fcde3d2b89a866215ef7',
  },
  'node_modules/@ondra/cordis-plugin-ondra-prompt-inject/lib/index.js': {
    '7d203d00dd9106066aab5654d44b8b03059cbf51234f521f0f6c56604c41d5f0',
    'fa4c80b41443b49dbe361b1b08385086dd543b12ad778b78a6dd482cb6a5811e',
  },
  'node_modules/@ondra/cordis-plugin-ondra-rhythm/lib/service.js': {
    '4b8350560104c359c6b8273ee288967bf88bc9dad0176dc687ca9f0e57976379',
  },
  'node_modules/@ondra/cordis-plugin-ondra-startup-check/lib/checks.js': {
    'c8ad3ef8f65eb8c96c5485244070e40a744e9906ccda3a5b3a500f41cbbb64d2',
  },
  'node_modules/@ondra/cordis-plugin-ondra-startup-check/lib/index.js': {
    'ab3fc7088124d4cf2c0c2edb22e5b5b16c0155d721660880780cde2be41ad5c2',
    'ed43c759b0fdf7ae397c5fb32b4bf90d70961f14de5a9461a6c315ebfb4b8625',
  },
  'node_modules/@ondra/cordis-plugin-ondra-startup-check/lib/service.js': {
    '6af93b0add326e252d4cdf80a1db16d19e4e8636d031188dfa5184beac66d342',
    'ffcba61bed7c8d2dba20172f78e56f955a896930d6e0e0949133c4e032abc517',
  },
  'node_modules/@ondra/cordis-plugin-ondra-startup-check/lib/source.js': {
    'a6d08b20e9ecccfdbf6ceea4ca8e7972014a9372c7008e9af548aef34b95efe3',
  },
  'node_modules/@ondra/cordis-plugin-ondra-store-json/lib/index.js': {
    '773b3415a45b0c9d2a0ac4170a647ebf974b993a8d8fe9ef7706298a8a64c169',
  },
};
