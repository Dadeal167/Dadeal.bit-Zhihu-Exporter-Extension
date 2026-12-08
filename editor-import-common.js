"use strict";

const EDITOR_IMPORT_CHANNEL = "dadealbit.zhihu-import.v1";

function isLocalDadealbitEditor(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "file:" || url.hostname) return false;
    const filename = decodeURIComponent(url.pathname.split("/").pop());
    return /^Dadealbit Markdown 编辑器(?:-特效版)?\.html$/u.test(filename) ||
      /^Dadealbit-Markdown-Editor-v\d+\.\d+\.\d+\.html$/.test(filename);
  } catch { return false; }
}

function isOnlineDadealbitEditor(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://dadealbit.xyz" &&
      (url.pathname === "/editor/" || url.pathname === "/editor/index.html");
  } catch { return false; }
}

function zhihuArticleUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (url.hostname === "zhuanlan.zhihu.com" && /^\/p\/\d+\/?$/.test(url.pathname) ||
        url.hostname === "www.zhihu.com" && /^\/question\/\d+\/answer\/\d+\/?$/.test(url.pathname)) {
      return url.origin + url.pathname.replace(/\/$/, "");
    }
  } catch { /* Invalid address. */ }
  return null;
}

function zhihuImageUrls(values) {
  if (!Array.isArray(values) || !values.length || values.length > 32) return null;
  const images = values.filter((value) => {
    if (typeof value !== "string" || value.length > 4096) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.port &&
        (url.hostname === "zhimg.com" || url.hostname.endsWith(".zhimg.com"));
    } catch { return false; }
  });
  return images.length === values.length ? [...new Set(images)] : null;
}
