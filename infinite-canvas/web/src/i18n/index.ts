import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import enUS from "@/i18n/locales/en-US";
import zhCN from "@/i18n/locales/zh-CN";

export type AppLocale = "zh-CN" | "en-US";

const LOCALE_STORAGE_KEY = "infinite-canvas:locale";

/** 非浏览器环境（测试 / SSR / 构建预渲染）里没有 localStorage，按默认语言起，不要在这里炸掉整条导入链 */
function readSavedLocale(): AppLocale {
    try {
        if (typeof localStorage === "undefined") return "zh-CN";
        return (localStorage.getItem(LOCALE_STORAGE_KEY) as AppLocale) || "zh-CN";
    } catch {
        return "zh-CN";
    }
}

i18n.use(initReactI18next).init({
    resources: {
        "zh-CN": { translation: zhCN },
        "en-US": { translation: enUS },
    },
    lng: readSavedLocale(),
    fallbackLng: "zh-CN",
    supportedLngs: ["zh-CN", "en-US"],
    initAsync: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
});

export function changeAppLocale(locale: AppLocale) {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    return i18n.changeLanguage(locale);
}

export default i18n;
