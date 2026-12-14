<?php
declare(strict_types=1);

define('ABSPATH', __DIR__);
define('ARRAY_A', 'ARRAY_A');
require __DIR__ . '/../src/Database/Table.php';
foreach (['ProjectAccessRepository', 'ProjectPermission', 'ProjectLockRepository'] as $class) {
    require __DIR__ . '/../src/Projects/' . $class . '.php';
}

function get_current_user_id(): int { return $GLOBALS['actor']; }
function current_user_can(string $cap): bool { return $cap === 'edit_posts' || ($cap === 'manage_options' && get_current_user_id() === 1); }
function get_user_by(string $key, int $id): false { return false; }
function sanitize_text_field(string $value): string { return $value; }
function wp_json_encode(mixed $value): string { return json_encode($value, JSON_THROW_ON_ERROR); }
function expect_project(bool $ok, string $message): void { if (!$ok) throw new RuntimeException($message); }

$wpdb = new class {
    public string $prefix = 'wp_';
    public ?array $lock = null;
    public function prepare(string $query, mixed ...$values): string { return $query; }
    public function get_row(string $query, string $format): ?array {
        if (str_contains($query, 'project_locks')) return $this->lock;
        return null;
    }
    public function insert(string $table, array $data, array $formats): bool {
        if ($this->lock !== null) return false;
        $this->lock = ['id' => 1] + $data;
        return true;
    }
    public function update(string $table, array $data, array $where, array $formats, array $whereFormats): void {
        if ($this->lock && !array_diff_assoc($where, $this->lock)) $this->lock = ['id' => 1] + $data;
    }
    public function delete(string $table, array $where, array $formats): void {
        if ($this->lock && !array_diff_assoc($where, $this->lock)) $this->lock = null;
    }
};
$project = ['id' => 11, 'ownerUserId' => 7];
$permissions = new PixflowDesign\WordPress\Projects\ProjectPermission();
$locks = new PixflowDesign\WordPress\Projects\ProjectLockRepository();
$actor = 7;
expect_project($permissions->can_manage_access($project), 'Project creator can share.');
$first = $locks->acquire(11, 'editor-a', 300);
expect_project($first['userId'] === 7, 'Lock acquired.');
$actor = 9;
expect_project(!$permissions->can_manage_access($project), 'An unrelated editor cannot change the access list.');
expect_project($locks->acquire(11, 'editor-a', 300)['userId'] === 7, 'Another user cannot take the lock by supplying its session ID.');
$locks->release(11, 'editor-a');
$locks->release(11);
expect_project($locks->find_for_project(11)['userId'] === 7, 'Another editor cannot release a lock.');
$actor = 7;
$locks->release(11, 'editor-a');
expect_project($locks->find_for_project(11) === null, 'Holder can release.');
$actor = 1;
expect_project($permissions->can_manage_access($project), 'Site administrator can manage sharing.');
echo "Project sharing and lock checks passed.\n";
