import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "../db/transaction.js";
import {
  AdminNotFoundError,
  RootAdminProtectedError,
  type AdminMutationStore,
} from "./admin-management.js";

export interface AdminDeletionResult {
  readonly deletedAdminId: number;
  /** 删除前属于该账号的上传会话 ID，供提交后清理临时分块目录，不返回给前端。 */
  readonly uploadIds: readonly string[];
}

interface AdminRoleRow extends RowDataPacket {
  readonly id: number | string;
  readonly role: string;
}

interface UploadIdRow extends RowDataPacket {
  readonly id: string;
}

function assertAdminId(adminId: number): void {
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new RangeError("管理员 ID 必须是正整数");
  }
}

/**
 * ADM-04：在一个事务中锁定并删除子管理员。
 * 登录会话、上传会话和 upload_parts 由外键级联清理；已完成 files 保留且 uploader_id
 * 由外键置空，uploader_name 快照不变；目录保留并仅由外键清空 created_by。
 * 提交后返回待清理的 uploadIds，磁盘失败由调用方兜底，不撤销数据库删除。
 */
export async function deleteSubadmin(
  store: AdminMutationStore,
  adminId: number,
): Promise<AdminDeletionResult> {
  assertAdminId(adminId);
  return withTransaction(store, async (connection) => {
    const [adminRows] = await connection.execute<AdminRoleRow[]>(
      "SELECT id, role FROM admins WHERE id = ? FOR UPDATE",
      [adminId],
    );
    const target = adminRows[0];
    if (!target) throw new AdminNotFoundError();
    if (target.role === "root") throw new RootAdminProtectedError();
    if (target.role !== "subadmin") throw new Error("管理员角色无效");

    const [uploadRows] = await connection.execute<UploadIdRow[]>(
      "SELECT id FROM upload_sessions WHERE admin_id = ? ORDER BY id ASC FOR UPDATE",
      [adminId],
    );
    const uploadIds = uploadRows.map((row) => String(row.id));

    const [deleted] = await connection.execute<ResultSetHeader>(
      "DELETE FROM admins WHERE id = ? AND role = 'subadmin'",
      [adminId],
    );
    if (deleted.affectedRows !== 1) {
      throw new Error("删除管理员失败");
    }
    return { deletedAdminId: adminId, uploadIds };
  });
}
