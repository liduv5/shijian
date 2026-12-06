/* 壳内标记：只有 Tauri 壳以 ?shell=1 打开时才加 html.shell。
   必须在 <head> 里、样式表之前同步加载，先上类再首绘，避免磨砂背景闪一下。
   Edge PWA 路径不带该参数，视觉完全不变。 */
if (location.search.indexOf('shell=1') >= 0) {
  document.documentElement.classList.add('shell');
}
