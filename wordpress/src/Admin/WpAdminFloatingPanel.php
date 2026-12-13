<?php

declare(strict_types=1);

namespace PixflowDesign\WordPress\Admin;

use PixflowDesign\WordPress\Assets\AssetRegistrar;

if (!defined('ABSPATH')) {
    exit;
}

final class WpAdminFloatingPanel
{
    public function __construct(
        private readonly AssetRegistrar $assets,
        private readonly WpAdminContext $context = new WpAdminContext(),
    ) {
    }

    public function register(): void
    {
        add_action('admin_bar_menu', [$this, 'add_admin_bar_nodes'], 89);
        add_action('admin_enqueue_scripts', [$this, 'enqueue_assets']);
    }

    public function add_admin_bar_nodes(\WP_Admin_Bar $admin_bar): void
    {
        if (!WpAdminSurfacePolicy::can_render_admin_surface() || !is_admin_bar_showing()) {
            return;
        }

        $admin_bar->add_node([
            'id' => 'pixflow-design',
            'parent' => 'top-secondary',
            'title' => '<span class="ab-icon pixflow-design-admin-bar__icon" aria-hidden="true"><img src="' . esc_url(PIXFLOW_DESIGN_ASSETS_URL . 'brand/pixflow-icon-light.svg') . '" alt="" /></span><span class="ab-label">' . esc_html__('Pixflow Design', 'pixflow-design') . '</span>',
            'href' => '#',
            'meta' => [
                'class' => 'pixflow-design-admin-bar',
                'title' => esc_attr__('Open Pixflow Design', 'pixflow-design'),
                'aria-label' => esc_attr__('Open Pixflow Design', 'pixflow-design'),
            ],
        ]);

        // Settings are available in Free. The menu reveals Workspace only
        // after current Pro access is confirmed, including activation in place.
        $admin_bar->add_node([
                'id' => 'pixflow-design-menu',
                'parent' => 'top-secondary',
                'title' => '<span class="ab-icon pixflow-design-admin-bar__icon" aria-hidden="true"><img src="' . esc_url(PIXFLOW_DESIGN_ASSETS_URL . 'brand/pixflow-menu-light.svg') . '" alt="" /></span><span class="ab-label">' . esc_html__('Open settings', 'pixflow-design') . '</span>',
                'href' => '#',
                'meta' => [
                    'class' => 'pixflow-design-admin-bar',
                    'title' => esc_attr__('Open settings', 'pixflow-design'),
                    'aria-label' => esc_attr__('Open settings', 'pixflow-design'),
                ],
        ]);
    }

    public function enqueue_assets(string $hook = ''): void
    {
        if (!WpAdminSurfacePolicy::can_render_admin_surface()) {
            return;
        }

        $this->assets->enqueue_wp_admin_assets($this->context->snapshot());
        $ordinary_screens = ['index.php', 'upload.php', 'edit.php', 'edit-comments.php', 'edit-tags.php', 'users.php',
            'plugins.php', 'tools.php', 'about.php', 'site-health.php', 'profile.php', 'options-general.php'];
        if (!in_array($hook, $ordinary_screens, true)) return;

        // Both handles serve the same toolbar CSS. Keep the later panel copy in cascade order.
        add_action('admin_print_styles', static function (): void {
            if (wp_style_is(AssetRegistrar::WP_ADMIN_STYLE_HANDLE, 'enqueued')) wp_dequeue_style('pixflow-design-admin-bar');
        }, 1);
        $app = AssetRegistrar::APP_SCRIPT_HANDLE;
        $handles = array_filter(wp_scripts()->registered[$app]->deps ?? [], static fn($h) => str_starts_with($h, 'pixflow-'));
        $handles[] = $app;
        // Keep the host, toolbar and status controller available during startup.
        // WordPress still resolves versions, dependencies and inline configuration.
        $filter = static function (array $candidates, string $host, callable $registry): callable {
            return static function (string $tag, string $handle) use ($candidates, $host, $registry): string {
                if (!in_array($handle, $candidates, true)) return $tag;
                // Another admin integration can depend on a shared Pixflow asset.
                // Leave that dependency eager, including dependencies of dependencies.
                $assets = $registry();
                $pending = array_diff($assets->queue, $candidates, [$host]);
                $visited = [];
                while ($pending) {
                    $name = array_pop($pending);
                    if (isset($visited[$name])) continue;
                    $visited[$name] = true;
                    $deps = $assets->registered[$name]->deps ?? [];
                    if (in_array($handle, $deps, true)) return $tag;
                    array_push($pending, ...$deps);
                }
                return '<template data-pixflow-asset>'.$tag.'</template>';
            };
        };
        add_filter('script_loader_tag', $filter($handles, AssetRegistrar::WP_ADMIN_SCRIPT_HANDLE, 'wp_scripts'), 100, 2);
        $handles[] = AssetRegistrar::STYLE_HANDLE;
        add_filter('style_loader_tag', $filter($handles, AssetRegistrar::WP_ADMIN_STYLE_HANDLE, 'wp_styles'), 100, 2);
    }
}
