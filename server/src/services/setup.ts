import type { Pool, RowDataPacket } from "mysql2/promise";

/** `admins` 表按角色唯一约束最多只有一个 root；其存在就代表系统已经完成初始化。 */
export type SetupStore = Pick<Pool, "execute">;

export interface SetupStatus {
  readonly initialized: boolean;
}

interface SetupStatusRow extends RowDataPacket {
  initialized: number | string;
}

/** 只返回初始化与否，不携带管理员资料、数据库或配置细节。 */
export async function getSetupStatus(store: SetupStore): Promise<SetupStatus> {
  const [rows] = await store.execute<SetupStatusRow[]>(
    "SELECT EXISTS(SELECT 1 FROM admins WHERE role = 'root') AS initialized",
  );
  return { initialized: Number(rows[0]?.initialized) === 1 };
}
