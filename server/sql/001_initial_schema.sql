-- MediaLattice 初始数据库结构（MySQL 8.0+ / InnoDB / utf8mb4）
-- 本文件由迁移器记录校验值；所有建表语句可重复执行。
-- 所有时间列均为 UTC 语义的 DATETIME(3)，由连接层强制 session time_zone = '+00:00'。

CREATE TABLE IF NOT EXISTS admins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  username VARCHAR(64) NOT NULL,
  display_name VARCHAR(100) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('root', 'subadmin') NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_login_at DATETIME(3) NULL,
  -- 仅 root 行取值为 1，其余为 NULL；配合唯一索引由数据库保证最多一个 root。
  root_guard TINYINT GENERATED ALWAYS AS (CASE WHEN role = 'root' THEN 1 ELSE NULL END) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_admins_username (username),
  UNIQUE KEY uq_admins_root_guard (root_guard),
  CONSTRAINT chk_admins_username CHECK (CHAR_LENGTH(TRIM(username)) BETWEEN 1 AND 64),
  CONSTRAINT chk_admins_display_name CHECK (CHAR_LENGTH(TRIM(display_name)) BETWEEN 1 AND 100),
  CONSTRAINT chk_admins_password_hash CHECK (CHAR_LENGTH(password_hash) > 0),
  CONSTRAINT chk_admins_root_username CHECK (role <> 'root' OR BINARY username = 'root'),
  CONSTRAINT chk_admins_is_active CHECK (is_active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  admin_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_sessions_token_hash (token_hash),
  KEY idx_sessions_admin_expires (admin_id, expires_at),
  KEY idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_admin FOREIGN KEY (admin_id) REFERENCES admins (id) ON DELETE CASCADE,
  CONSTRAINT chk_sessions_token_hash CHECK (CHAR_LENGTH(token_hash) = 64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS folders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(64) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_folders_name (name),
  KEY idx_folders_created_by (created_by),
  CONSTRAINT fk_folders_creator FOREIGN KEY (created_by) REFERENCES admins (id) ON DELETE SET NULL,
  CONSTRAINT chk_folders_name CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  title VARCHAR(255) NOT NULL,
  description TEXT NULL,
  original_name VARCHAR(255) NOT NULL,
  storage_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  extension VARCHAR(32) NOT NULL DEFAULT '',
  size BIGINT UNSIGNED NOT NULL,
  mime_type VARCHAR(255) NOT NULL,
  checksum_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  system_type ENUM('image', 'video', 'audio', 'pdf', 'word', 'excel', 'text', 'other') NOT NULL DEFAULT 'other',
  folder_id BIGINT UNSIGNED NULL,
  uploader_id BIGINT UNSIGNED NULL,
  uploader_name VARCHAR(100) NOT NULL,
  uploaded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_files_storage_key (storage_key),
  KEY idx_files_folder (folder_id),
  KEY idx_files_uploader (uploader_id),
  KEY idx_files_uploaded_at (uploaded_at),
  KEY idx_files_title (title),
  KEY idx_files_size (size),
  KEY idx_files_type_uploaded (system_type, uploaded_at),
  CONSTRAINT fk_files_folder FOREIGN KEY (folder_id) REFERENCES folders (id) ON DELETE SET NULL,
  CONSTRAINT fk_files_uploader FOREIGN KEY (uploader_id) REFERENCES admins (id) ON DELETE SET NULL,
  CONSTRAINT chk_files_title CHECK (CHAR_LENGTH(TRIM(title)) BETWEEN 1 AND 255),
  CONSTRAINT chk_files_original_name CHECK (CHAR_LENGTH(TRIM(original_name)) BETWEEN 1 AND 255),
  CONSTRAINT chk_files_storage_key CHECK (CHAR_LENGTH(storage_key) BETWEEN 1 AND 64),
  CONSTRAINT chk_files_checksum CHECK (CHAR_LENGTH(checksum_sha256) = 64),
  CONSTRAINT chk_files_uploader_name CHECK (CHAR_LENGTH(TRIM(uploader_name)) BETWEEN 1 AND 100)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS tags (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tags_name (name),
  CONSTRAINT chk_tags_name CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS file_tags (
  file_id BIGINT UNSIGNED NOT NULL,
  tag_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (file_id, tag_id),
  KEY idx_file_tags_tag (tag_id),
  CONSTRAINT fk_file_tags_file FOREIGN KEY (file_id) REFERENCES files (id) ON DELETE CASCADE,
  CONSTRAINT fk_file_tags_tag FOREIGN KEY (tag_id) REFERENCES tags (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS upload_sessions (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  admin_id BIGINT UNSIGNED NOT NULL,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(255) NOT NULL,
  declared_size BIGINT UNSIGNED NOT NULL,
  chunk_size INT UNSIGNED NOT NULL,
  total_chunks BIGINT UNSIGNED NOT NULL,
  status ENUM('pending', 'completed', 'cancelled', 'expired') NOT NULL DEFAULT 'pending',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  completed_file_id BIGINT UNSIGNED NULL,
  archive_title VARCHAR(255) NULL,
  archive_description TEXT NULL,
  archive_folder_id BIGINT UNSIGNED NULL,
  archive_tags JSON NULL,
  -- pending 行取 1，其余状态取 NULL；配合唯一索引由数据库保证同一管理员同一指纹只有一个 pending。
  pending_guard TINYINT GENERATED ALWAYS AS (CASE WHEN status = 'pending' THEN 1 ELSE NULL END) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_upload_sessions_completed_file (completed_file_id),
  UNIQUE KEY uq_upload_sessions_pending (admin_id, fingerprint, pending_guard),
  KEY idx_upload_sessions_admin_status (admin_id, status, expires_at),
  KEY idx_upload_sessions_expires (status, expires_at),
  KEY idx_upload_sessions_archive_folder (archive_folder_id),
  CONSTRAINT fk_upload_sessions_admin FOREIGN KEY (admin_id) REFERENCES admins (id) ON DELETE CASCADE,
  CONSTRAINT fk_upload_sessions_file FOREIGN KEY (completed_file_id) REFERENCES files (id) ON DELETE CASCADE,
  CONSTRAINT fk_upload_sessions_archive_folder FOREIGN KEY (archive_folder_id) REFERENCES folders (id) ON DELETE SET NULL,
  CONSTRAINT chk_upload_sessions_fingerprint CHECK (CHAR_LENGTH(fingerprint) = 64),
  CONSTRAINT chk_upload_sessions_chunk_size CHECK (chunk_size > 0),
  CONSTRAINT chk_upload_sessions_total_chunks CHECK (total_chunks = CEIL(declared_size / chunk_size)),
  CONSTRAINT chk_upload_sessions_completed_link CHECK (
    (status = 'completed' AND completed_file_id IS NOT NULL)
    OR (status <> 'completed' AND completed_file_id IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS upload_parts (
  upload_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  part_index BIGINT UNSIGNED NOT NULL,
  size BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (upload_id, part_index),
  CONSTRAINT fk_upload_parts_session FOREIGN KEY (upload_id) REFERENCES upload_sessions (id) ON DELETE CASCADE,
  CONSTRAINT chk_upload_parts_size CHECK (size > 0),
  CONSTRAINT chk_upload_parts_sha256 CHECK (CHAR_LENGTH(sha256) = 64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
