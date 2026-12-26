import type { Pool, PoolConnection } from "mysql2/promise";

/** 事务辅助函数保留为独立导出，便于业务层显式控制提交/回滚。 */
export async function beginTransaction(connection: PoolConnection): Promise<void> {
  await connection.beginTransaction();
}

export async function commitTransaction(connection: PoolConnection): Promise<void> {
  await connection.commit();
}

export async function rollbackTransaction(connection: PoolConnection): Promise<void> {
  await connection.rollback();
}

export function releaseConnection(connection: PoolConnection): void {
  connection.release();
}

/**
 * 获取连接并执行显式事务：正常提交，抛错一定回滚，最后一定归还连接。
 * 业务异常原样上抛，由统一错误层决定对外文案。
 */
export async function withTransaction<T>(
  pool: Pick<Pool, "getConnection">,
  work: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const connection = await pool.getConnection();
  try {
    await beginTransaction(connection);
    const result = await work(connection);
    await commitTransaction(connection);
    return result;
  } catch (error) {
    try {
      await rollbackTransaction(connection);
    } catch {
      // 回滚失败不覆盖原始异常；连接仍会在 finally 中释放。
    }
    throw error;
  } finally {
    releaseConnection(connection);
  }
}
