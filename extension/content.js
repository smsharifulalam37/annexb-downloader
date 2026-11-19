// Notes Ctrl+click (always hand to the app) and Alt+click (leave it to the browser) on links,
// so the background script can honour it when the download starts. Reads nothing else.

function onClick(e) {
  if (!e.ctrlKey && !e.altKey) return;
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  if (!a || !/^https?:/i.test(a.href)) return;
  chrome.runtime.sendMessage({ cmd: "modifier", url: a.href, mode: e.altKey ? "skip" : "force" }).catch(() => {});
}

// capture phase: before the page's own handlers can stop the event
document.addEventListener("click", onClick, true);
document.addEventListener("auxclick", onClick, true);
