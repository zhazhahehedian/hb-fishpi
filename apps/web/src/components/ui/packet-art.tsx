export function PacketArt({ activityId }: { activityId?: string }) {
  // 创建时生成的 UUID v4 末位是随机的。取最低位，所有人看到同一张封面。
  const cover =
    activityId && /[13579bdf]$/i.test(activityId)
      ? "/milk-frog-hongbao.png"
      : "/tiger-hongbao.png";
  return (
    <span className="packet-art" aria-hidden="true">
      <span className="packet-print">
        <img src={cover} alt="" decoding="async" />
      </span>
      <span className="packet-coin" />
    </span>
  );
}
