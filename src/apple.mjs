// App Store facts that change over time live in this one file.
// Sources, checked 2026-12-30:
// https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
// https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/
// https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/
// https://developer.apple.com/documentation/appstoreconnectapi/managing-metadata-in-your-app-by-using-locale-shortcodes

export const DATA_VERSION = "2026-12-30";

// `size` is what shotproof captures and renders: the largest size App Store
// Connect takes for that display slot.
export const displays = {
  "iphone-6.9": {
    label: 'iPhone 6.9"',
    family: "iphone",
    size: [1320, 2868],
    displayType: "APP_IPHONE_67",
  },
  "iphone-6.3": {
    label: 'iPhone 6.3"',
    family: "iphone",
    size: [1206, 2622],
    displayType: "APP_IPHONE_61",
  },
  "ipad-13": {
    label: 'iPad 13"',
    family: "ipad",
    size: [2064, 2752],
    displayType: "APP_IPAD_PRO_3GEN_129",
  },
};

export const MAX_SCREENSHOTS = 10;

// Characters, except keywords which App Store Connect counts in bytes.
export const fields = {
  title: { min: 2, max: 30, singleLine: true },
  subtitle: { max: 30, singleLine: true },
  promoText: { max: 170 },
  description: { max: 4000, required: true },
  releaseNotes: { max: 4000 },
  keywords: { max: 100, bytes: true },
};

// App Store Connect locale -> [AppleLanguages value, AppleLocale value].
export const locales = {
  "ar-SA": ["ar", "ar_SA"],
  "bn-BD": ["bn", "bn_BD"],
  ca: ["ca", "ca_ES"],
  "zh-Hans": ["zh-Hans", "zh_CN"],
  "zh-Hant": ["zh-Hant", "zh_TW"],
  hr: ["hr", "hr_HR"],
  cs: ["cs", "cs_CZ"],
  da: ["da", "da_DK"],
  "nl-NL": ["nl", "nl_NL"],
  "en-AU": ["en-AU", "en_AU"],
  "en-CA": ["en-CA", "en_CA"],
  "en-GB": ["en-GB", "en_GB"],
  "en-US": ["en", "en_US"],
  fi: ["fi", "fi_FI"],
  "fr-FR": ["fr", "fr_FR"],
  "fr-CA": ["fr-CA", "fr_CA"],
  "de-DE": ["de", "de_DE"],
  el: ["el", "el_GR"],
  "gu-IN": ["gu", "gu_IN"],
  he: ["he", "he_IL"],
  hi: ["hi", "hi_IN"],
  hu: ["hu", "hu_HU"],
  id: ["id", "id_ID"],
  it: ["it", "it_IT"],
  ja: ["ja", "ja_JP"],
  "kn-IN": ["kn", "kn_IN"],
  ko: ["ko", "ko_KR"],
  ms: ["ms", "ms_MY"],
  "ml-IN": ["ml", "ml_IN"],
  "mr-IN": ["mr", "mr_IN"],
  no: ["nb", "nb_NO"],
  "or-IN": ["or", "or_IN"],
  pl: ["pl", "pl_PL"],
  "pt-BR": ["pt-BR", "pt_BR"],
  "pt-PT": ["pt-PT", "pt_PT"],
  "pa-IN": ["pa", "pa_IN"],
  ro: ["ro", "ro_RO"],
  ru: ["ru", "ru_RU"],
  sk: ["sk", "sk_SK"],
  "sl-SI": ["sl", "sl_SI"],
  "es-MX": ["es-MX", "es_MX"],
  "es-ES": ["es", "es_ES"],
  sv: ["sv", "sv_SE"],
  "ta-IN": ["ta", "ta_IN"],
  "te-IN": ["te", "te_IN"],
  th: ["th", "th_TH"],
  tr: ["tr", "tr_TR"],
  uk: ["uk", "uk_UA"],
  "ur-PK": ["ur", "ur_PK"],
  vi: ["vi", "vi_VN"],
};
