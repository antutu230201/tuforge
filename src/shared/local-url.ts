// 判断一个地址是不是"本机地址"。内置浏览器只允许打开这类地址，agent 的 open_preview 工具也一样。
// 主进程、preload/渲染层、agent 工具三方共用，避免各写一份、规则不一致。

/**
 * 是否是本机地址：http(s)://localhost、127.0.0.1、[::1]，可带端口和路径。
 * 故意不认 localhost 的子域名（如 localhost.evil.com）和 127.0.0.2 这类写法，规则收紧一点更安全。
 */
export function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/|#|\?|$)/i.test(url.trim())
}
