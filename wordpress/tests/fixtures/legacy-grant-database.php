<?php

declare(strict_types=1);

// Simulates a conditional usermeta update, including a competing change from another blog.
trait LegacyGrantDatabase
{
    public string $usermeta = 'wp_usermeta';
    public string $last_error = '';

    public function prepare($sql, ...$args): array
    {
        return str_contains($sql, $this->usermeta) ? ['usermeta', ...$args] : $args;
    }

    public function get_var(array $args): ?string
    {
        [, $user, $key] = $args;
        $value = get_user_meta($user, $key, true);
        return $value === '' ? null : maybe_serialize($value);
    }

    public function update_legacy_metadata(array $args): int|false
    {
        [, $value, $user, $key, $raw] = $args;
        $pending = $GLOBALS['before_legacy_update'] ?? null;
        unset($GLOBALS['before_legacy_update']);
        if ($pending) $pending();
        if (!empty($GLOBALS['legacy_unavailable'])) return false;
        if (maybe_serialize(get_user_meta($user, $key, true)) !== $raw) return 0;
        $GLOBALS['meta'][$user][$key] = maybe_unserialize($value);
        return 1;
    }
}
function maybe_unserialize($raw) { return unserialize($raw, ['allowed_classes' => false]); }
