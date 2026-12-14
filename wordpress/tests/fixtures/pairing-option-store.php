<?php
declare(strict_types=1);

// Small database double for the option-name unique index and conditional updates.
function get_option($key, $default = false) { return $GLOBALS['site_options'][home_url()][$key] ?? $default; }
function wp_cache_delete($key, $group): void {}
function maybe_serialize($value) { return is_array($value) ? serialize($value) : $value; }

require_once __DIR__ . '/legacy-grant-database.php';
$wpdb = new class {
    use LegacyGrantDatabase;
    public string $options = 'wp_options';
    public function query(array $args): int|false {
        if ($args[0] === 'usermeta') return $this->update_legacy_metadata($args);
        [$key, $serialized] = $args;
        $pending = $GLOBALS['before_reserve'] ?? null;
        unset($GLOBALS['before_reserve']);
        if ($pending) $pending();
        if (get_option($key, null) !== null) return 0;
        $GLOBALS['site_options'][home_url()][$key] = unserialize($serialized, ['allowed_classes' => false]);
        return 1;
    }
    public function update($table, array $values, array $where): int {
        $pending = $GLOBALS['before_replace'] ?? null;
        unset($GLOBALS['before_replace']);
        if ($pending) $pending();
        $key = $where['option_name'];
        if (maybe_serialize(get_option($key, null)) !== $where['option_value']) return 0;
        $GLOBALS['site_options'][home_url()][$key] = unserialize($values['option_value'], ['allowed_classes' => false]);
        return 1;
    }
};
require_once dirname(__DIR__, 2) . '/src/Pages/AtomicDestinationStore.php';

require_once dirname(__DIR__, 2) . '/src/Admin/LegacyGrantStore.php';
function is_serialized($value): bool { return is_string($value) && preg_match('/^a:[0-9]+:/', $value) === 1; }
