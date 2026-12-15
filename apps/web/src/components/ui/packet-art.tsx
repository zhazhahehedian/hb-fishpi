// 每次整页加载抽一次，站内跳转和表单更新沿用同一张封面。
const cover =
  Math.random() < 0.5 ? "/tiger-hongbao.png" : "/milk-frog-hongbao.png";

export function PacketArt() {
  return (
    <span className="packet-art" aria-hidden="true">
      <span className="packet-print">
        <img src={cover} alt="" decoding="async" />
      </span>
      <span className="packet-coin" />
    </span>
  );
}
