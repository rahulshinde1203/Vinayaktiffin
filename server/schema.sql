-- Vinayak Tiffin Service — MySQL tables (MySQL 8+ or MariaDB 10.5+)
-- Safe to run again: existing data is kept.

CREATE TABLE IF NOT EXISTS settings (
  k VARCHAR(40)  NOT NULL PRIMARY KEY,
  v VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS menu (
  id          CHAR(36)      NOT NULL PRIMARY KEY,
  date        DATE          NOT NULL,
  name        VARCHAR(60)   NOT NULL,
  description VARCHAR(140)  NOT NULL DEFAULT '',
  price       DECIMAL(10,2) NOT NULL,
  position    INT           NOT NULL DEFAULT 0,
  INDEX menu_date (date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS orders (
  id         VARCHAR(20)   NOT NULL PRIMARY KEY,
  date       DATE          NOT NULL,
  name       VARCHAR(60)   NOT NULL,
  mobile     CHAR(10)      NOT NULL,
  items      TEXT          NOT NULL,
  total      DECIMAL(10,2) NOT NULL,
  status     VARCHAR(10)   NOT NULL DEFAULT 'placed',
  paid       TINYINT(1)    NOT NULL DEFAULT 0,
  created_at DATETIME      NOT NULL,
  updated_at DATETIME      NOT NULL,
  -- only one active (not cancelled) order per mobile per day
  active_key VARCHAR(24) GENERATED ALWAYS AS (IF(status <> 'cancelled', CONCAT(mobile, '|', date), NULL)) STORED,
  UNIQUE KEY one_active (active_key),
  INDEX orders_date (date),
  INDEX orders_mobile (mobile)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
