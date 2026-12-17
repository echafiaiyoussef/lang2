-- MySQL 8.0+ Schema for Smart Laundry POS (migrated from Supabase)

CREATE TABLE IF NOT EXISTS `orders` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `order_number` VARCHAR(191) NOT NULL,
  `customer_name` VARCHAR(255) NOT NULL,
  `customer_phone` VARCHAR(64) NOT NULL,
  `order_type` VARCHAR(64) DEFAULT 'Normal',
  `items` JSON NULL,
  `subtotal` DOUBLE DEFAULT 0,
  `tax` DOUBLE DEFAULT 0,
  `total` DOUBLE DEFAULT 0,
  `custom_adjustment` DOUBLE DEFAULT 0,
  `is_paid` BOOLEAN DEFAULT FALSE,
  `payment_method` VARCHAR(64) DEFAULT 'Cash',
  `status` VARCHAR(64) DEFAULT 'Received',
  `notified_1h` BOOLEAN DEFAULT FALSE,
  `notified_24h` BOOLEAN DEFAULT FALSE,
  `notified_48h` BOOLEAN DEFAULT FALSE,
  `laundry_id` VARCHAR(64) NULL,
  `created_at` DATETIME(3) NULL,
  `updated_at` DATETIME(3) NULL,
  INDEX `idx_orders_laundry` (`laundry_id`),
  INDEX `idx_orders_created` (`created_at`),
  INDEX `idx_orders_laundry_created` (`laundry_id`, `created_at`),
  INDEX `idx_orders_number` (`order_number`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `categories` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `price` DOUBLE NOT NULL DEFAULT 0,
  `icon` TEXT NULL,
  `price_normal` DOUBLE DEFAULT 0,
  `price_urgent` DOUBLE DEFAULT 0,
  `price_ironing` DOUBLE DEFAULT 0,
  `price_no_ironing` DOUBLE DEFAULT 0,
  `laundry_id` VARCHAR(64) NULL,
  `created_at` DATETIME(3) NULL,
  INDEX `idx_categories_laundry` (`laundry_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `inventory` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `stock` DOUBLE DEFAULT 0,
  `unit` VARCHAR(64) DEFAULT 'كجم',
  `threshold` DOUBLE DEFAULT 1,
  `laundry_id` VARCHAR(64) NULL,
  INDEX `idx_inventory_laundry` (`laundry_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `subscription_packages` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `total_items` INT NOT NULL,
  `price` DOUBLE NOT NULL,
  `duration_days` INT NOT NULL,
  `laundry_id` VARCHAR(64) NULL,
  `created_at` DATETIME(3) NULL,
  INDEX `idx_pkgs_laundry` (`laundry_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `subscriptions` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `customer_name` VARCHAR(255) NOT NULL,
  `customer_phone` VARCHAR(64) NOT NULL,
  `package_id` VARCHAR(64) NULL,
  `items_remaining` DOUBLE NOT NULL DEFAULT 0,
  `total_items` DOUBLE NOT NULL DEFAULT 0,
  `expiry_date` DATETIME(3) NOT NULL,
  `is_active` BOOLEAN DEFAULT TRUE,
  `laundry_id` VARCHAR(64) NULL,
  `created_at` DATETIME(3) NULL,
  INDEX `idx_subs_laundry` (`laundry_id`),
  INDEX `idx_subs_package` (`package_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `settings` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `key` VARCHAR(191) NOT NULL UNIQUE,
  `value` JSON NOT NULL,
  `laundry_id` VARCHAR(64) NULL,
  `updated_at` DATETIME(3) NULL,
  INDEX `idx_settings_laundry` (`laundry_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `profiles` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `email` VARCHAR(191) NULL,
  `role` VARCHAR(32) DEFAULT 'staff',
  `full_name` VARCHAR(255) NULL,
  `laundry_id` VARCHAR(64) NULL,
  `laundry_name` VARCHAR(255) NULL,
  `saas_plan` VARCHAR(64) NULL,
  `saas_expiry` DATETIME(3) NULL,
  `saas_status` VARCHAR(32) DEFAULT 'active',
  `password_hash` VARCHAR(255) NULL,
  `is_disabled` BOOLEAN DEFAULT FALSE,
  `updated_at` DATETIME(3) NULL,
  INDEX `idx_profiles_laundry` (`laundry_id`),
  INDEX `idx_profiles_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `laundries` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `owner_id` VARCHAR(64) NULL,
  `subscription_plan` VARCHAR(64) DEFAULT 'trial',
  `subscription_expiry` DATETIME(3) NULL,
  `created_at` DATETIME(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
