<?php

declare(strict_types=1);

namespace PixflowDesign\WordPress\Admin;

if (!defined('ABSPATH')) {
    exit;
}

final class LegacyGrantStore
{
    /**
     * Earlier releases read a network-wide usermeta map. Publish terminal state there before
     * acknowledging a revocation or allowing an approved action to execute. Rollouts must drain
     * older workers because their unconditional writes cannot participate in this compare-and-set.
     *
     * @param array<string, array<string, mixed>> $targets Rows retired by the site-local store.
     */
    public static function retire(int $user, string $key, string $field, array $targets, bool $exclusive = false): bool
    {
        global $wpdb;
        $targets = array_filter($targets, static fn(array $row): bool => empty($row['siteIssued']));
        if (!$targets) return true;

        for ($attempt = 0; $attempt < 5; $attempt++) {
            // Read the same first row as WordPress metadata, bypassing a possibly stale object cache.
            $raw = $wpdb->get_var($wpdb->prepare(
                "SELECT meta_value FROM {$wpdb->usermeta} WHERE user_id = %d AND meta_key = %s ORDER BY umeta_id ASC LIMIT 1",
                $user, $key
            ));
            if ($wpdb->last_error !== '') return false;
            if ($raw === null || $raw === '') return true;
            if (!is_serialized($raw)) return false;
            $map = @unserialize($raw, ['allowed_classes' => false]);
            if (!is_array($map)) return false;
            $changed = false;
            foreach ($targets as $id => $target) {
                if (!array_key_exists($id, $map)) continue;
                $row = $map[$id];
                if (!is_array($row) || !is_scalar($row['userId'] ?? null) || (int) $row['userId'] !== $user
                    || !is_string($row['siteId'] ?? null) || $row['siteId'] !== ($target['siteId'] ?? '')
                    || !is_string($row['tokenHash'] ?? null) || !hash_equals((string) ($target['tokenHash'] ?? ''), $row['tokenHash'])) return false;
                if (!empty($row[$field])) {
                    if ($exclusive) return false;
                    continue;
                }
                $map[$id][$field] = time();
                $changed = true;
            }
            if (!$changed) return true;

            // HEX compares exact bytes on both MySQL and SQLite regardless of text collation.
            // A deleted or changed row must never be recreated from an obsolete snapshot.
            $written = $wpdb->query($wpdb->prepare(
                "UPDATE {$wpdb->usermeta} SET meta_value = %s WHERE user_id = %d AND meta_key = %s AND HEX(meta_value) = HEX(%s)",
                maybe_serialize($map), $user, $key, $raw
            ));
            if ($written === false) return false;
            if ($written > 0) {
                wp_cache_delete($user, 'user_meta');
                return true;
            }
        }
        return false;
    }
}
