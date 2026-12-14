<?php

declare(strict_types=1);

namespace PixflowDesign\WordPress\Media;

if (!defined('ABSPATH')) {
    exit;
}

final class MediaLibraryService
{
    private const MAX_ATTACHMENT_CONTENT_BYTES = 16 * 1024 * 1024;
    private const MAX_GENERATED_IMAGE_PIXELS = 64 * 1024 * 1024;
    private const MEDIA_ID_WINDOW = 512;
    private const META_PIXFLOW_MEDIA = '_pixflow_design_media';
    private const META_SOURCE = '_pixflow_design_media_source';
    private const META_PROJECT_UUID = '_pixflow_design_project_uuid';
    private const META_PROMPT = '_pixflow_design_prompt';
    private const META_PROVIDER = '_pixflow_design_provider';
    private const META_SURFACE = '_pixflow_design_surface';
    private const META_CONTENT_SHA256 = '_pixflow_design_media_sha256';

    /** Keep existing attachment URLs valid. Prepare all replacements before changing any public file. */
    public function overwrite_image(int $id, array $upload, string $expected_hash): array|\WP_Error
    {
        $path = get_attached_file($id, true);
        $root = realpath(wp_get_upload_dir()['basedir']);
        $mime = get_post_mime_type($id);
        $input = $upload['tmp_name'] ?? '';
        if (get_post_type($id) !== 'attachment' || !$root || !$path || !is_file($path) || is_link($path)
            || !str_starts_with(wp_normalize_path((string) realpath($path)), trailingslashit(wp_normalize_path($root)))
            || !in_array($mime, ['image/png','image/jpeg','image/webp'], true)) {
            return new \WP_Error('unsupported', 'This attachment cannot be overwritten.', ['status' => 400]);
        }
        if (($upload['error'] ?? -1) !== UPLOAD_ERR_OK || !is_uploaded_file($input) || wp_get_image_mime($input) !== $mime) {
            return new \WP_Error('format', 'Overwrite requires the original file format.', ['status' => 400]);
        }
        $size = wp_getimagesize($input);
        if (!$size || $size[0] * $size[1] > 32000000) return new \WP_Error('dimensions', 'Unsupported image dimensions.', ['status' => 400]);
        $dir = dirname($path);
        $stage = $dir . '/.pixflow-' . wp_generate_uuid4();
        if (!mkdir($stage, 0700)) return new \WP_Error('stage', 'Could not prepare image replacement.', ['status'=>500]);
        $lock = fopen(get_temp_dir() . 'pixflow-media-' . hash('sha256', $path) . '.lock', 'c');
        $backups = [];
        $installed = [];
        try {
            if (!$lock || !flock($lock, LOCK_EX | LOCK_NB) || !hash_equals((string) hash_file('sha256', $path), $expected_hash))
                return new \WP_Error('changed', 'The original has changed or is being edited. Reopen it before overwriting.', ['status'=>409]);
            $meta = wp_get_attachment_metadata($id) ?: [];
            $full = $stage . '/' . basename($path);
            if (!move_uploaded_file($input, $full)) throw new \RuntimeException();
            $files = [basename($path) => $full];
            $old_sizes = $meta['sizes'] ?? [];
            $meta['sizes'] = [];
            $registered = wp_get_registered_image_subsizes();
            foreach ($old_sizes as $name => $old) {
                $filename = $old['file'] ?? '';
                if (!$filename || wp_basename($filename) !== $filename || $filename === basename($path) || !preg_match('/\.(?:jpe?g|png|webp|avif|gif)$/i', $filename) || is_link($dir.'/'.$filename))
                    throw new \RuntimeException();
                $editor = wp_get_image_editor($full);
                if (is_wp_error($editor)) throw new \RuntimeException();
                $width = min((int)$old['width'], $size[0]);
                $height = min((int)$old['height'], $size[1]);
                if ($width < 1 || $height < 1) throw new \RuntimeException();
                if ($width !== $size[0] || $height !== $size[1]) {
                    $resized = $editor->resize($width, $height, $registered[$name]['crop'] ?? false);
                    if (is_wp_error($resized)) throw new \RuntimeException();
                }
                $result = $editor->save($stage.'/'.$filename, $old['mime-type'] ?? $mime);
                if (is_wp_error($result) || !is_file($result['path'])) throw new \RuntimeException();
                $files[$filename] = $result['path'];
                $meta['sizes'][$name] = array_merge($old, ['width'=>$result['width'], 'height'=>$result['height'], 'filesize'=>filesize($result['path'])]);
            }
            $meta['width']=$size[0]; $meta['height']=$size[1]; $meta['filesize']=filesize($full);
            foreach ($files as $filename => $staged) {
                $dest=$dir.'/'.$filename;
                if (file_exists($dest)) {
                    $backup=$stage.'/'.wp_generate_uuid4();
                    if (!rename($dest,$backup)) throw new \RuntimeException();
                    $backups[$dest]=$backup;
                }
                if (!rename($staged,$dest)) throw new \RuntimeException();
                $installed[]=$dest;
            }
            if (!wp_update_attachment_metadata($id,$meta) && wp_get_attachment_metadata($id)!==$meta) throw new \RuntimeException();
            if (metadata_exists('post',$id,self::META_CONTENT_SHA256)) update_post_meta($id,self::META_CONTENT_SHA256,hash_file('sha256',$path));
            clean_post_cache($id);
            return $this->get($id);
        } catch (\Throwable $error) {
            foreach ($installed as $dest) wp_delete_file($dest);
            foreach ($backups as $dest=>$backup) rename($backup,$dest);
            return new \WP_Error('overwrite_failed','Could not replace the image.', ['status'=>500]);
        } finally {
            if ($lock) fclose($lock);
            foreach (glob($stage.'/*') ?: [] as $file) wp_delete_file($file);
            rmdir($stage);
        }
    }

    public function list(array $args = []): array|\WP_Error
    {
        $page = max(1, (int) ($args['page'] ?? 1));
        $per_page = min(100, max(1, (int) ($args['perPage'] ?? 40)));
        $type = sanitize_key((string) ($args['type'] ?? 'all'));
        $source = sanitize_key((string) ($args['source'] ?? 'all'));
        $search = sanitize_text_field((string) ($args['search'] ?? ''));

        global $wpdb;
        $site_inventory = current_user_can('manage_options');
        $extensions = [];
        foreach (wp_get_mime_types() as $pattern => $registered) {
            $extensions[$registered] ??= explode('|', $pattern)[0];
        }
        // Restricted filters describe registered types, independent of other users' media.
        $mimes = $site_inventory
            ? $wpdb->get_col("SELECT DISTINCT post_mime_type FROM {$wpdb->posts} WHERE post_type = 'attachment' AND post_status = 'inherit' AND post_mime_type <> ''")
            : array_keys($extensions);
        $groups = [];
        foreach ($mimes as $mime) {
            $family = explode('/', $mime)[0];
            $kind = in_array($family, ['image', 'audio', 'video', 'font'], true) ? $family
                : ($mime === 'application/pdf' ? 'pdf'
                    : (preg_match('~(?:font|woff|opentype|truetype|ms-fontobject)~i', $mime) ? 'font'
                        : (wp_ext2type($extensions[$mime] ?? '') ?: 'file')));
            $groups[$kind][] = $mime;
        }
        $labels = ['image' => __('Images'), 'video' => __('Video'), 'audio' => __('Audio'), 'font' => __('Fonts'),
            'pdf' => 'PDF', 'document' => __('Documents'), 'spreadsheet' => __('Spreadsheets'), 'interactive' => __('Interactive'),
            'text' => __('Text'), 'archive' => __('Archives'), 'code' => __('Code'), 'file' => __('Files')];
        $available = [];
        foreach ($labels + array_combine(array_keys($groups), array_map('ucfirst', array_keys($groups))) as $kind => $label) {
            if (isset($groups[$kind])) {
                $available[] = ['value' => $kind, 'label' => $label];
            }
        }

        $query_args = [
            'post_type' => 'attachment',
            'post_status' => 'inherit',
            'posts_per_page' => $per_page,
            'paged' => $page,
            'orderby' => 'date',
            'order' => 'DESC',
        ];
        $next_cursor = null;
        if (!$site_inventory) {
            // Bound SQL, object authorization and cache growth per call. Search-independent
            // windows keep paging metadata identical when only a hidden attachment matches.
            $upper = (int) ($args['cursor'] ?? 0);
            if ($upper <= 0) {
                $high = $wpdb->get_var("SELECT MAX(ID) FROM {$wpdb->posts}");
                if ($wpdb->last_error) return new \WP_Error('pixflow_media_inventory_unavailable', 'Could not load the media inventory.', ['status' => 503]);
                $upper = max(0, (int) $high);
                // Older clients can still walk the library using numbered fixed-size windows.
                if ($page > 1) $upper = max(0, $upper - min($page - 1, intdiv($upper, $per_page) + 1) * $per_page);
            }
            $window = array_key_exists('cursor', $args) && $args['cursor'] !== null ? self::MEDIA_ID_WINDOW : $per_page;
            $lower = max(1, $upper - $window + 1);
            $next_cursor = $lower > 1 ? $lower - 1 : null;
            $query_args['post__in'] = $upper > 0 ? range($lower, $upper) : [0];
            $query_args['posts_per_page'] = $window;
            $query_args['paged'] = 1;
            $query_args['orderby'] = 'ID';
            $query_args['no_found_rows'] = true;
            $query_args['cache_results'] = false;
        }
        if ($type !== 'all') {
            if (isset($groups[$type])) {
                $query_args['post_mime_type'] = $groups[$type];
            } else {
                $query_args['post__in'] = [0];
            }
        }

        if ($search !== '') {
            $query_args['s'] = $search;
        }

        if ($source === 'pixflow') {
            $query_args['meta_query'] = [
                [
                    'key' => self::META_PIXFLOW_MEDIA,
                    'value' => '1',
                    'compare' => '=',
                ],
            ];
        }

        if (isset($args['folder']) && $args['folder'] !== 'all') {
            $filter = MediaFolders::filter((string)($args['folderProvider'] ?? 'pixflow'), (int)$args['folder']);
            if (is_wp_error($filter)) return $filter;
            $query_args['tax_query'] = $filter;
        }
        $query = new \WP_Query($query_args);
        $items = [];
        foreach ($query->posts as $post) {
            if (!$post instanceof \WP_Post) {
                continue;
            }
            $item = $this->format_item((int) $post->ID);
            if ($item !== null) {
                if (!$site_inventory && count($items) === $per_page) {
                    $next_cursor = (int) $post->ID;
                    break;
                }
                $items[] = $item;
            }
        }

        return [
            'items' => $items,
            'total' => $site_inventory ? (int) $query->found_posts : null,
            'nextCursor' => $next_cursor,
            'page' => $page,
            'perPage' => $per_page,
            'availableTypes' => $available,
        ];
    }

    /** @return array<string, mixed>|\WP_Error */
    public function get(int $attachment_id): array|\WP_Error
    {
        if ($attachment_id <= 0 || get_post_type($attachment_id) !== 'attachment') {
            return new \WP_Error('pixflow_media_attachment_not_found', 'The selected WordPress attachment was not found.', ['status' => 404]);
        }
        if (!current_user_can('read_post', $attachment_id)) {
            return new \WP_Error('pixflow_media_attachment_forbidden', 'The current user cannot read this attachment.', ['status' => 403]);
        }
        $item = $this->format_item($attachment_id);
        return is_array($item)
            ? $item
            : new \WP_Error('pixflow_media_attachment_unsupported', 'The selected attachment is not supported by Pixflow Media.', ['status' => 422]);
    }

    public function import_wp_attachments(array $attachment_ids): array
    {
        $items = [];
        foreach ($attachment_ids as $attachment_id) {
            $attachment_id = (int) $attachment_id;
            if (!$this->is_supported_attachment($attachment_id) || !current_user_can('edit_post', $attachment_id)) {
                continue;
            }
            $this->mark_pixflow_media($attachment_id, 'wp-library');
            $item = $this->format_item($attachment_id);
            if ($item !== null) {
                $items[] = $item;
            }
        }
        return $items;
    }

    /**
     * Read an authenticated attachment through PHP. This avoids depending on
     * the development web server's handling of Unicode upload filenames.
     */
    public function read_attachment_content(int $attachment_id): array|\WP_Error
    {
        if ($attachment_id <= 0 || get_post_type($attachment_id) !== 'attachment') {
            return new \WP_Error('pixflow_media_attachment_not_found', 'The selected WordPress attachment was not found.', ['status' => 404]);
        }
        if (!current_user_can('read_post', $attachment_id)) {
            return new \WP_Error('pixflow_media_attachment_forbidden', 'The current user cannot read this attachment.', ['status' => 403]);
        }

        $file = get_attached_file($attachment_id);
        if (!is_string($file) || $file === '' || !is_file($file) || !is_readable($file)) {
            return new \WP_Error('pixflow_media_attachment_unreadable', 'The selected WordPress attachment file could not be read.', ['status' => 404]);
        }

        $size = filesize($file);
        if (!is_int($size) || $size < 0) {
            return new \WP_Error('pixflow_media_attachment_unreadable', 'The selected WordPress attachment size could not be read.', ['status' => 500]);
        }
        if ($size > self::MAX_ATTACHMENT_CONTENT_BYTES) {
            return new \WP_Error('pixflow_media_attachment_too_large', 'The selected WordPress attachment is too large to attach in chat.', ['status' => 413]);
        }

        $content = file_get_contents($file);
        if (!is_string($content)) {
            return new \WP_Error('pixflow_media_attachment_unreadable', 'The selected WordPress attachment file could not be read.', ['status' => 500]);
        }

        $filename = sanitize_file_name(basename($file));
        return [
            'attachmentId' => $attachment_id,
            'libraryUrl' => add_query_arg('pixflow_media_id', $attachment_id, admin_url('index.php')),
            'filename' => $filename !== '' ? $filename : sprintf('attachment-%d', $attachment_id),
            'mimeType' => sanitize_mime_type((string) get_post_mime_type($attachment_id)) ?: 'application/octet-stream',
            'contentBase64' => base64_encode($content),
            'sizeBytes' => $size,
        ];
    }

    public function handle_upload(string $field = 'file', array $metadata = []): array|\WP_Error
    {
        if (empty($_FILES[$field]) || !is_array($_FILES[$field])) {
            return new \WP_Error('pixflow_media_missing_file', 'No upload file was provided.', ['status' => 400]);
        }

        $original_filename = sanitize_file_name((string) ($_FILES[$field]['name'] ?? 'pixflow-media'));
        $mime = sanitize_mime_type((string) ($_FILES[$field]['type'] ?? ''));
        if (!$this->is_supported_mime($mime)) {
            return new \WP_Error('pixflow_media_unsupported_type', 'Only image, video, and audio files can be added to Pixflow Media.', ['status' => 400]);
        }

        // Generated files come through the same upload endpoint as ordinary
        // user uploads. Give them a meaningful, collision-safe name before
        // WordPress creates the attachment instead of preserving provider
        // placeholders such as "unnamed-file".
        $metadata = $this->prepare_generated_metadata($metadata, $original_filename, $mime);
        if (sanitize_key((string) ($metadata['source'] ?? '')) === 'generated'
            && !empty($metadata['filename'])
        ) {
            $_FILES[$field]['name'] = (string) $metadata['filename'];
        }

        $this->load_media_includes();
        // Upscaled copies are explicitly saved for their full pixel dimensions.
        $upscaled = in_array($mime, ['image/png', 'image/webp', 'image/jpeg'], true) && ($metadata['surface'] ?? '') === 'upscaler';
        $keep_full_size = static fn () => false;
        if ($upscaled) {
            add_filter('big_image_size_threshold', $keep_full_size, PHP_INT_MAX);
        }
        try {
            $attachment_id = media_handle_upload($field, 0);
        } finally {
            if ($upscaled) {
                remove_filter('big_image_size_threshold', $keep_full_size, PHP_INT_MAX);
            }
        }
        if (is_wp_error($attachment_id)) {
            return $attachment_id;
        }

        $this->mark_pixflow_media((int) $attachment_id, 'upload');
        $this->apply_metadata((int) $attachment_id, $metadata);
        return $this->format_item((int) $attachment_id) ?? [];
    }

    public function save_generated(array $input, bool $preserve_original = false): array|\WP_Error
    {
        $filename = sanitize_file_name((string) ($input['filename'] ?? 'pixflow-media'));
        $mime = sanitize_mime_type((string) ($input['mimeType'] ?? ''));
        $source_url = esc_url_raw((string) ($input['url'] ?? ''));
        $content_base64 = (string) ($input['contentBase64'] ?? '');
        $content_sha256 = '';

        if ($filename === '') {
            $filename = 'pixflow-media';
        }

        $input = $this->prepare_generated_metadata($input, $filename, $mime);
        $filename = sanitize_file_name((string) ($input['filename'] ?? $filename)) ?: $filename;

        $decoded = null;
        if ($source_url === '' && $content_base64 !== '') {
            // Allow wrapped Base64 but bound the input before allocating decoded bytes.
            if (strlen($content_base64) > 24 * 1024 * 1024) {
                return new \WP_Error('pixflow_media_invalid_payload', 'Generated media exceeds the Pixflow media limit.', ['status' => 413]);
            }
            $decoded = base64_decode($content_base64, true);
            if (!is_string($decoded) || $decoded === '') {
                return new \WP_Error('pixflow_media_invalid_payload', 'Generated media payload is not valid base64.', ['status' => 400]);
            }
            if (strlen($decoded) > self::MAX_ATTACHMENT_CONTENT_BYTES) {
                return new \WP_Error('pixflow_media_invalid_payload', 'Generated media exceeds the Pixflow media limit.', ['status' => 413]);
            }
            $content_sha256 = hash('sha256', $decoded);
            $existing_id = $this->find_attachment_by_content_hash($content_sha256, $mime);
            if ($existing_id > 0) {
                // Reuse mutates both SVG dimensions and user metadata.
                if (!current_user_can('edit_post', $existing_id)) {
                    return new \WP_Error('pixflow_media_attachment_forbidden', 'The current user cannot update this attachment.', ['status' => 403]);
                }
                $this->ensure_svg_attachment_dimensions($existing_id);
                $this->apply_metadata($existing_id, $input);
                $existing = $this->format_item($existing_id);
                if (is_array($existing)) {
                    return [...$existing, 'reused' => true];
                }
            }
        }

        if ($source_url !== '') {
            $attachment_id = $this->sideload_url($source_url, $filename, $preserve_original);
        } elseif ($decoded !== null && $mime !== '') {
            $attachment_id = $this->insert_bytes($decoded, $filename, $mime, $preserve_original);
        } else {
            return new \WP_Error('pixflow_media_missing_source', 'Provide a generated media URL or base64 payload.', ['status' => 400]);
        }

        if (is_wp_error($attachment_id)) {
            return $attachment_id;
        }

        $id = (int) $attachment_id;
        $this->mark_pixflow_media($id, 'generated');
        $this->apply_metadata($id, $input);
        if ($content_sha256 !== '') {
            update_post_meta($id, self::META_CONTENT_SHA256, $content_sha256);
        }

        return $this->format_item($id) ?? [];
    }

    /**
     * Resolve a generated project-file copy to the native attachment that
     * WordPress already serves reliably. Generated attachment filenames are
     * intentionally rewritten from the prompt, so content identity is the
     * stable join between the project canvas file and Media Library.
     */
    public function generated_attachment_url_for_path(string $path): string
    {
        if ($path === '' || !is_file($path) || !is_readable($path)) return '';
        $sha256 = hash_file('sha256', $path);
        if (!is_string($sha256) || !preg_match('/^[a-f0-9]{64}$/', $sha256)) return '';

        $query = new \WP_Query([
            'post_type' => 'attachment',
            'post_status' => 'inherit',
            'posts_per_page' => 1,
            'fields' => 'ids',
            'no_found_rows' => true,
            'meta_query' => [[
                'key' => self::META_CONTENT_SHA256,
                'value' => $sha256,
                'compare' => '=',
            ]],
        ]);
        $attachment_id = (int) ($query->posts[0] ?? 0);
        if ($attachment_id <= 0 || !current_user_can('read_post', $attachment_id)) return '';
        $url = wp_get_attachment_url($attachment_id);
        return is_string($url) && $url !== '' ? esc_url_raw($url) : '';
    }

    private function find_attachment_by_content_hash(string $sha256, string $mime): int
    {
        if (!preg_match('/^[a-f0-9]{64}$/', $sha256)) {
            return 0;
        }
        $query = new \WP_Query([
            'post_type' => 'attachment',
            'post_status' => 'inherit',
            'posts_per_page' => 1,
            'fields' => 'ids',
            'no_found_rows' => true,
            'meta_query' => [[
                'key' => self::META_CONTENT_SHA256,
                'value' => $sha256,
                'compare' => '=',
            ]],
        ]);
        $attachment_id = isset($query->posts[0]) ? (int) $query->posts[0] : 0;
        if ($attachment_id <= 0) {
            return 0;
        }
        $stored_mime = sanitize_mime_type((string) get_post_mime_type($attachment_id));
        $compressed_image = $stored_mime === 'image/webp' && in_array($mime, ['image/png', 'image/jpeg', 'image/webp', 'image/avif'], true);
        return $mime === '' || $stored_mime === sanitize_mime_type($mime) || $compressed_image ? $attachment_id : 0;
    }

    private function sideload_url(string $url, string $filename, bool $preserve_original = false): int|\WP_Error
    {
        $this->load_media_includes();
        $tmp = $this->download_media_to_tempfile($url, $filename);
        if (is_wp_error($tmp)) return $tmp;

        $validation = $this->validate_sideload_file((string) $tmp, $filename);
        if (is_wp_error($validation)) {
            @unlink((string) $tmp);
            return $validation;
        }

        $prepared = $preserve_original
            ? ['path' => (string) $tmp, 'filename' => $filename]
            : GeneratedImageCompression::prepare((string) $tmp, $filename);
        if (is_wp_error($prepared)) {
            @unlink((string) $tmp);
            return $prepared;
        }
        $keep_full_size = static fn () => false;
        if ($preserve_original) {
            add_filter('big_image_size_threshold', $keep_full_size, PHP_INT_MAX);
        }
        try {
            $attachment_id = media_handle_sideload([
                'name' => $prepared['filename'],
                'tmp_name' => $prepared['path'],
            ], 0);
        } finally {
            if ($preserve_original) {
                remove_filter('big_image_size_threshold', $keep_full_size, PHP_INT_MAX);
            }
            @unlink((string) $tmp);
            if ($prepared['path'] !== $tmp) @unlink($prepared['path']);
        }

        return is_wp_error($attachment_id) ? $attachment_id : (int) $attachment_id;
    }

    private function download_media_to_tempfile(string $url, string $filename): string|\WP_Error
    {
        $tmp = wp_tempnam($filename);
        if (!$tmp) return new \WP_Error('pixflow_media_temp_failed', 'Could not prepare the media download.', ['status' => 500]);
        $response = wp_safe_remote_get($url, [
            'stream' => true,
            'filename' => $tmp,
            'timeout' => 60,
            'limit_response_size' => self::MAX_ATTACHMENT_CONTENT_BYTES + 1,
            'decompress' => false,
            'headers' => ['Accept-Encoding' => 'identity'],
        ]);
        if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) {
            @unlink($tmp);
            return is_wp_error($response) ? $response : new \WP_Error('pixflow_media_invalid_download', 'The media download failed.', ['status' => 422]);
        }
        clearstatcache(true, $tmp);
        if (filesize($tmp) > self::MAX_ATTACHMENT_CONTENT_BYTES) {
            @unlink($tmp);
            return new \WP_Error('pixflow_media_invalid_download', 'Downloaded media exceeds the Pixflow media limit.', ['status' => 413]);
        }
        return $tmp;
    }

    /**
     * Reject transport wrappers, HTML error pages, and other non-media bytes
     * before WordPress creates an attachment that Bricks cannot render.
     */
    private function validate_sideload_file(string $file, string $filename, string $declared_mime = ''): bool|\WP_Error
    {
        $size = is_file($file) ? (int) filesize($file) : 0;
        if ($size <= 0 || $size > self::MAX_ATTACHMENT_CONTENT_BYTES) {
            return new \WP_Error(
                'pixflow_media_invalid_download',
                'The downloaded media file is empty or exceeds the Pixflow media limit.',
                ['status' => 422]
            );
        }

        $extension = strtolower((string) pathinfo($filename, PATHINFO_EXTENSION));
        if ($extension === 'svg') {
            $svg = file_get_contents($file);
            $clean = is_string($svg) && trim($svg) !== '' ? $this->sanitize_svg($svg) : null;
            if (!is_string($clean) || ($declared_mime !== '' && $declared_mime !== 'image/svg+xml')
                || file_put_contents($file, $clean) !== strlen($clean)) {
                return new \WP_Error(
                    'pixflow_media_invalid_image',
                    'The downloaded file is not a valid SVG image.',
                    ['status' => 422]
                );
            }
            return true;
        }

        $expected = (string) (wp_check_filetype($filename)['type'] ?? '');
        if (!$this->is_supported_mime($expected) || $expected === 'image/svg+xml') {
            return new \WP_Error('pixflow_media_unsupported_type', 'The filename must have an allowed media extension.', ['status' => 422]);
        }
        if (str_starts_with($expected, 'image/')) {
            $info = @getimagesize($file);
            $mime = (string) ($info['mime'] ?? '');
            if ($mime === 'image/vnd.microsoft.icon') $mime = 'image/x-icon';
            if ($expected === 'image/vnd.microsoft.icon') $expected = 'image/x-icon';
            if ($declared_mime === 'image/vnd.microsoft.icon') $declared_mime = 'image/x-icon';
            if ($mime !== $expected || ($declared_mime !== '' && $declared_mime !== $mime)) {
                return new \WP_Error('pixflow_media_invalid_image', 'Image bytes must match the filename and media type.', ['status' => 422]);
            }
            if ((int) $info[0] * (int) $info[1] > self::MAX_GENERATED_IMAGE_PIXELS) {
                return new \WP_Error('pixflow_media_image_dimensions', 'Generated image dimensions exceed the processing limit.', ['status' => 413]);
            }
            return true;
        }

        // WordPress groups M4A and MP3 under audio/mpeg, and WebM can be audio-only.
        $expected = match ($extension) {
            'm4a', 'm4b' => 'audio/mp4',
            default => $this->canonical_media_mime($expected),
        };
        $accepted = $extension === 'webm' ? ['video/webm', 'audio/webm'] : [$expected];
        $declared = $this->canonical_media_mime($declared_mime);
        // WordPress attachment exports may use the historical M4A MIME.
        if (in_array($extension, ['m4a', 'm4b'], true) && $declared === 'audio/mpeg') $declared = 'audio/mp4';
        if ($declared !== '' && !in_array($declared, $accepted, true)) {
            return new \WP_Error('pixflow_media_unsupported_type', 'The media type does not match the filename.', ['status' => 422]);
        }
        if ($declared !== '') $accepted = [$declared];
        $detected = class_exists(\finfo::class) ? $this->canonical_media_mime((string) (new \finfo(FILEINFO_MIME_TYPE))->file($file)) : '';
        if (in_array($detected, $accepted, true)) return true;

        if ($detected === '' || str_starts_with($detected, 'audio/') || str_starts_with($detected, 'video/')
            || in_array($detected, ['application/ogg', 'application/octet-stream', 'application/mp4', 'application/x-matroska'], true)) {
            // Use the parsed container and stream when fileinfo is absent or ambiguous.
            if (!class_exists(\getID3::class, false)) require_once ABSPATH . WPINC . '/ID3/getid3.php';
            $parser = new \getID3();
            $parser->option_tags_process = false;
            $info = $parser->analyze($file);
            $parsed = $this->canonical_media_mime((string) ($info['mime_type'] ?? ''));
            if ($parsed === 'application/ogg') $parsed = empty($info['video']['dataformat']) ? 'audio/ogg' : 'video/ogg';
            $stream = explode('/', $parsed)[0];
            if (in_array($parsed, $accepted, true) && !empty($info[$stream]['dataformat']) && empty($info['error'])) return true;
        }
        return new \WP_Error('pixflow_media_invalid_download', 'The uploaded media does not match its file type.', ['status' => 422]);
    }

    private function canonical_media_mime(string $mime): string
    {
        return match (strtolower($mime)) {
            'audio/mp3', 'audio/x-mp3', 'audio/mpeg3' => 'audio/mpeg',
            'audio/wave', 'audio/x-wav', 'audio/vnd.wave' => 'audio/wav',
            'audio/x-flac' => 'audio/flac',
            'audio/x-m4a', 'audio/m4a' => 'audio/mp4',
            'video/x-m4v' => 'video/mp4',
            'audio/x-hx-aac-adts', 'audio/x-aac' => 'audio/aac',
            'video/avi', 'video/msvideo', 'video/x-msvideo' => 'video/avi',
            'audio/x-midi' => 'audio/midi',
            default => strtolower($mime),
        };
    }

    private function insert_bytes(string $bytes, string $filename, string $mime, bool $preserve_original): int|\WP_Error
    {
        if (!$this->is_supported_mime($mime)) {
            return new \WP_Error('pixflow_media_unsupported_type', 'Only image, video, and audio files can be saved to Pixflow Media.', ['status' => 400]);
        }
        $is_svg = $mime === 'image/svg+xml';
        if ($is_svg && strtolower(pathinfo($filename, PATHINFO_EXTENSION)) !== 'svg') {
            $filename = sanitize_file_name(pathinfo($filename, PATHINFO_FILENAME)) . '.svg';
        }
        $this->load_media_includes();
        $temp = wp_tempnam($filename);
        if (!$temp) return new \WP_Error('pixflow_media_temp_failed', 'Could not prepare the media file.', ['status' => 500]);
        $prepared = null;
        $svg_dimensions = [];
        try {
            if (file_put_contents($temp, $bytes) !== strlen($bytes)) {
                return new \WP_Error('pixflow_media_temp_failed', 'Could not write the media file.', ['status' => 500]);
            }
            clearstatcache(true, $temp);
            $validation = $this->validate_sideload_file($temp, $filename, $mime);
            if (is_wp_error($validation)) return $validation;
            if ($is_svg) {
                $bytes = file_get_contents($temp);
                if ($bytes === false) return new \WP_Error('pixflow_media_invalid_image', 'Could not read the sanitized image.', ['status' => 500]);
                $svg_dimensions = $this->extract_svg_dimensions($bytes);
            } elseif (!$preserve_original && in_array($mime, ['image/png', 'image/jpeg', 'image/webp', 'image/avif'], true)) {
                $prepared = GeneratedImageCompression::prepare($temp, $filename);
                if (is_wp_error($prepared)) return $prepared;
                $bytes = file_get_contents($prepared['path']);
                if (!is_string($bytes) || $bytes === '') return new \WP_Error('pixflow_media_invalid_image', 'Could not read the compressed image.', ['status' => 500]);
                $filename = $prepared['filename'];
                $mime = $prepared['mime'];
            }
        } finally {
            @unlink($temp);
            if (is_array($prepared) && $prepared['path'] !== $temp) @unlink($prepared['path']);
        }

        $allow_svg = static function (array $mimes): array {
            $mimes['svg'] = 'image/svg+xml';
            return $mimes;
        };
        if ($is_svg) {
            add_filter('upload_mimes', $allow_svg);
        }
        try {
            $upload = wp_upload_bits($filename, null, $bytes);
        } finally {
            if ($is_svg) {
                remove_filter('upload_mimes', $allow_svg);
            }
        }
        if (!empty($upload['error'])) {
            return new \WP_Error('pixflow_media_upload_failed', (string) $upload['error'], ['status' => 500]);
        }

        $attachment_id = wp_insert_attachment([
            'post_mime_type' => $mime,
            'post_title' => sanitize_text_field(pathinfo($filename, PATHINFO_FILENAME)),
            'post_content' => '',
            'post_status' => 'inherit',
        ], (string) $upload['file']);

        if (is_wp_error($attachment_id)) {
            return $attachment_id;
        }

        $this->load_media_includes();
        $metadata = wp_generate_attachment_metadata((int) $attachment_id, (string) $upload['file']);
        $metadata = is_array($metadata) ? $metadata : [];
        if (isset($svg_dimensions['width'], $svg_dimensions['height'])) {
            // Bricks builds its lazy placeholder and intrinsic aspect ratio
            // from WordPress attachment metadata. Core does not generate SVG
            // dimensions, so preserve the sanitized document's real canvas.
            $metadata['width'] = $svg_dimensions['width'];
            $metadata['height'] = $svg_dimensions['height'];
        }
        if (is_array($metadata)) {
            wp_update_attachment_metadata((int) $attachment_id, $metadata);
        }

        return (int) $attachment_id;
    }

    private function sanitize_svg(string $svg): string|\WP_Error
    {
        if (strlen($svg) > 8 * 1024 * 1024) {
            return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains a disallowed document declaration.', ['status' => 400]);
        }
        // Older drawing tools emit this exact SVG 1.1 declaration. Discard
        // it before parsing so the document never resolves the external DTD.
        $standard_doctype = <<<'REGEX'
~\A((?:\xEF\xBB\xBF)?\s*(?:<\?xml\s+[^?]*\?>\s*)?)<!DOCTYPE\s+svg\s+PUBLIC\s+(['"])-//W3C//DTD SVG 1\.1//EN\2\s+(['"])https?://www\.w3\.org/Graphics/SVG/1\.1/DTD/svg11\.dtd\3\s*>~
REGEX;
        $svg = preg_replace($standard_doctype, '$1', $svg, 1) ?? $svg;
        if (preg_match('/<!DOCTYPE|<!ENTITY/i', $svg)) {
            return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains a disallowed document declaration.', ['status' => 400]);
        }

        $previous = libxml_use_internal_errors(true);
        $document = new \DOMDocument();
        $loaded = $document->loadXML($svg, LIBXML_NONET | LIBXML_NOBLANKS | LIBXML_NOERROR | LIBXML_NOWARNING);
        libxml_clear_errors();
        libxml_use_internal_errors($previous);
        if (!$loaded || $document->doctype || !$document->documentElement || strtolower($document->documentElement->localName) !== 'svg'
            || (new \DOMXPath($document))->query('//processing-instruction()')->length > 0) {
            return new \WP_Error('pixflow_media_invalid_svg', 'The SVG document could not be parsed safely.', ['status' => 400]);
        }

        $blocked_elements = ['script', 'iframe', 'object', 'embed', 'foreignobject', 'link', 'meta'];
        // Drawing tools commonly include namespaced RDF metadata. It is unnecessary for rendering.
        foreach (iterator_to_array($document->getElementsByTagName('metadata')) as $metadata) {
            $metadata->parentNode?->removeChild($metadata);
        }
        foreach ($document->getElementsByTagName('*') as $node) {
            $element_name = strtolower($node->localName);
            if (($node->namespaceURI !== null && $node->namespaceURI !== 'http://www.w3.org/2000/svg')
                || in_array($element_name, $blocked_elements, true)) {
                return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains an executable or embedded document element.', ['status' => 400]);
            }
            // Only visual properties may be mutated after the static SVG has been checked.
            if (in_array($element_name, ['set', 'animate', 'animatetransform', 'animatecolor'], true)
                && !in_array(strtolower($node->getAttribute('attributeName')), ['x','y','x1','x2','y1','y2','cx','cy','r','rx','ry','width','height','d','points','opacity','fill-opacity','stroke-opacity','stroke-width','transform'], true)) {
                return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG animates a disallowed attribute.', ['status' => 400]);
            }
            if ($element_name === 'style' && $this->svg_css_is_unsafe((string) $node->textContent)) {
                return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains unsafe stylesheet content.', ['status' => 400]);
            }
            if (!$node->hasAttributes()) {
                continue;
            }
            foreach (iterator_to_array($node->attributes) as $attribute) {
                $name = strtolower($attribute->localName);
                $value = html_entity_decode(trim($attribute->value), ENT_QUOTES | ENT_HTML5, 'UTF-8');
                if (str_starts_with($name, 'on') || strtolower($attribute->nodeName) === 'xml:base') {
                    return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains an event-handler attribute.', ['status' => 400]);
                }
                if (in_array($name, ['href', 'xlink:href'], true)) {
                    if (str_starts_with($value, '#')) {
                        continue;
                    }
                    if (preg_match('#^data:image/(?:png|jpe?g|gif|webp);base64,([a-z0-9+/=\s]+)$#i', $value, $match)) {
                        $embedded = base64_decode(preg_replace('/\s+/', '', (string) ($match[1] ?? '')), true);
                        if (is_string($embedded) && $embedded !== '' && strlen($embedded) <= 6 * 1024 * 1024) {
                            continue;
                        }
                    }
                    return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains an external or unsafe embedded resource.', ['status' => 400]);
                }
                if ($this->svg_css_is_unsafe($value)) {
                    return new \WP_Error('pixflow_media_unsafe_svg', 'The SVG contains an unsafe CSS or URL value.', ['status' => 400]);
                }
            }
        }

        $sanitized = $document->saveXML($document->documentElement);
        if (!is_string($sanitized) || trim($sanitized) === '') {
            return new \WP_Error('pixflow_media_invalid_svg', 'The sanitized SVG was empty.', ['status' => 400]);
        }
        return $sanitized;
    }

    /**
     * @return array{width:int,height:int}|array{}
     */
    private function extract_svg_dimensions(string $svg): array
    {
        $previous = libxml_use_internal_errors(true);
        $document = new \DOMDocument();
        $loaded = $document->loadXML($svg, LIBXML_NONET | LIBXML_NOBLANKS | LIBXML_NOERROR | LIBXML_NOWARNING);
        libxml_clear_errors();
        libxml_use_internal_errors($previous);
        if (!$loaded || !$document->documentElement || strtolower($document->documentElement->localName) !== 'svg') {
            return [];
        }

        $root = $document->documentElement;
        $parse_length = static function (string $value): int {
            if (!preg_match('/^\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*$/i', $value, $match)) {
                return 0;
            }
            return max(0, (int) round((float) $match[1]));
        };
        $width = $parse_length($root->getAttribute('width'));
        $height = $parse_length($root->getAttribute('height'));

        if (($width <= 0 || $height <= 0) && preg_match('/^\s*[-+0-9.e]+[\s,]+[-+0-9.e]+[\s,]+([0-9.e+-]+)[\s,]+([0-9.e+-]+)\s*$/i', $root->getAttribute('viewBox'), $match)) {
            if ($width <= 0) {
                $width = max(0, (int) round((float) $match[1]));
            }
            if ($height <= 0) {
                $height = max(0, (int) round((float) $match[2]));
            }
        }

        return $width > 0 && $height > 0 ? ['width' => $width, 'height' => $height] : [];
    }

    private function ensure_svg_attachment_dimensions(int $attachment_id): void
    {
        if (sanitize_mime_type((string) get_post_mime_type($attachment_id)) !== 'image/svg+xml') {
            return;
        }
        $metadata = wp_get_attachment_metadata($attachment_id);
        $metadata = is_array($metadata) ? $metadata : [];
        if ((int) ($metadata['width'] ?? 0) > 0 && (int) ($metadata['height'] ?? 0) > 0) {
            return;
        }
        $file = get_attached_file($attachment_id);
        if (!is_string($file) || $file === '' || !is_file($file)) {
            return;
        }
        $svg = file_get_contents($file);
        if (!is_string($svg) || $svg === '') {
            return;
        }
        $svg_dimensions = $this->extract_svg_dimensions($svg);
        if (!isset($svg_dimensions['width'], $svg_dimensions['height'])) {
            return;
        }
        $metadata['width'] = $svg_dimensions['width'];
        $metadata['height'] = $svg_dimensions['height'];
        wp_update_attachment_metadata($attachment_id, $metadata);
    }

    private function svg_css_is_unsafe(string $value): bool
    {
        if (str_contains($value, '\\') || str_contains($value, '/*') || preg_match('/(?:javascript\s*:|@import|expression\s*\(|behavior\s*:)/i', $value)) {
            return true;
        }
        if (!preg_match_all('/url\(\s*([\'"]?)(.*?)\1\s*\)/is', $value, $matches)) {
            return false;
        }
        foreach ($matches[2] ?? [] as $target) {
            if (!preg_match('/^#[a-z0-9_.:-]+$/i', trim((string) $target))) {
                return true;
            }
        }
        return false;
    }

    private function mark_pixflow_media(int $attachment_id, string $source): void
    {
        update_post_meta($attachment_id, self::META_PIXFLOW_MEDIA, '1');
        update_post_meta($attachment_id, self::META_SOURCE, sanitize_key($source));
    }

    private function apply_metadata(int $attachment_id, array $metadata): void
    {
        $source = sanitize_key((string) ($metadata['source'] ?? ''));
        if ($source !== '') {
            update_post_meta($attachment_id, self::META_SOURCE, $source);
        }
        $this->set_optional_meta($attachment_id, self::META_PROJECT_UUID, sanitize_text_field((string) ($metadata['projectUuid'] ?? '')));
        $this->set_optional_meta($attachment_id, self::META_PROMPT, sanitize_textarea_field((string) ($metadata['prompt'] ?? '')));
        $this->set_optional_meta($attachment_id, self::META_PROVIDER, sanitize_text_field((string) ($metadata['provider'] ?? '')));
        $this->set_optional_meta($attachment_id, self::META_SURFACE, sanitize_key((string) ($metadata['surface'] ?? '')));

        $title = sanitize_text_field((string) ($metadata['title'] ?? ''));
        $caption = sanitize_textarea_field((string) ($metadata['caption'] ?? ''));
        $description = sanitize_textarea_field((string) ($metadata['description'] ?? ''));
        if ($title !== '' || $caption !== '' || $description !== '') {
            $post_update = ['ID' => $attachment_id];
            if ($title !== '') $post_update['post_title'] = $title;
            if ($caption !== '') $post_update['post_excerpt'] = $caption;
            if ($description !== '') $post_update['post_content'] = $description;
            wp_update_post($post_update);
        }

        $alt_text = sanitize_text_field((string) ($metadata['altText'] ?? $metadata['alt'] ?? ''));
        if ($alt_text !== '') {
            update_post_meta($attachment_id, '_wp_attachment_image_alt', $alt_text);
        }
    }

    /**
     * Add human-readable WordPress attachment metadata for generated media.
     * User uploads retain their original filename and metadata behavior.
     */
    private function prepare_generated_metadata(array $metadata, string $filename, string $mime): array
    {
        if (sanitize_key((string) ($metadata['source'] ?? '')) !== 'generated') {
            return $metadata;
        }

        $prompt = sanitize_textarea_field((string) ($metadata['prompt'] ?? ''));
        $title = sanitize_text_field((string) ($metadata['title'] ?? ''));
        if ($title === '') {
            $title = GeneratedMediaNaming::title($prompt, (string) ($metadata['surface'] ?? 'media'));
        }

        $extension = $this->generated_extension($filename, $mime, (string) ($metadata['surface'] ?? ''));
        $slug = GeneratedMediaNaming::filename_stem($title, $prompt, (string) ($metadata['surface'] ?? 'media'));
        // Explicit import names are caller-authored metadata, not provider
        // prompt text. Keep the safe basename while normalizing the extension.
        $requested_filename = sanitize_file_name((string) ($metadata['filename'] ?? ''));
        $requested_stem = (string) pathinfo($requested_filename, PATHINFO_FILENAME);
        $safe_filename = sanitize_file_name(($requested_stem !== '' ? $requested_stem : $slug) . '.' . $extension);

        return [
            ...$metadata,
            'filename' => $safe_filename,
            'title' => $title,
            'altText' => sanitize_text_field((string) ($metadata['altText'] ?? $title)),
            'caption' => sanitize_textarea_field((string) ($metadata['caption'] ?? '')),
            'description' => sanitize_textarea_field((string) ($metadata['description'] ?? ($prompt !== '' ? 'Generated by Pixflow Design from this brief: ' . $prompt : 'Generated by Pixflow Design.'))),
        ];
    }

    /**
     * Provider placeholders such as "unnamed-file" are not extensions. Keep
     * the real media type from the upload/provider response when the source
     * filename is absent or synthetic.
     */
    private function generated_extension(string $filename, string $mime, string $surface = ''): string
    {
        $extension = strtolower((string) pathinfo($filename, PATHINFO_EXTENSION));
        $allowed = [
            'avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'webp', 'svg',
            'mp4', 'webm', 'mov', 'm4v', 'mp3', 'wav', 'ogg', 'm4a', 'aac',
        ];
        if (in_array($extension, $allowed, true)) {
            return $extension === 'jpeg' ? 'jpg' : $extension;
        }

        $from_mime = match (strtolower(trim(explode(';', $mime)[0]))) {
            'image/jpeg' => 'jpg',
            'image/webp' => 'webp',
            'image/gif' => 'gif',
            'image/svg+xml' => 'svg',
            'image/avif' => 'avif',
            'video/mp4' => 'mp4',
            'video/webm' => 'webm',
            'video/quicktime' => 'mov',
            'audio/mpeg' => 'mp3',
            'audio/wav', 'audio/x-wav' => 'wav',
            'audio/ogg' => 'ogg',
            'audio/mp4' => 'm4a',
            default => '',
        };
        if ($from_mime !== '') return $from_mime;

        return match ($surface) {
            'video' => 'mp4',
            'audio' => 'mp3',
            default => 'png',
        };
    }

    private function set_optional_meta(int $attachment_id, string $key, string $value): void
    {
        if ($value === '') {
            delete_post_meta($attachment_id, $key);
            return;
        }
        update_post_meta($attachment_id, $key, $value);
    }

    private function is_supported_attachment(int $attachment_id): bool
    {
        if ($attachment_id <= 0 || get_post_type($attachment_id) !== 'attachment') {
            return false;
        }
        return $this->is_supported_mime((string) get_post_mime_type($attachment_id));
    }

    private function is_supported_mime(string $mime): bool
    {
        return str_starts_with($mime, 'image/')
            || str_starts_with($mime, 'video/')
            || str_starts_with($mime, 'audio/');
    }

    private function format_item(int $attachment_id): ?array
    {
        if (get_post_type($attachment_id) !== 'attachment' || !current_user_can('read_post', $attachment_id)) {
            return null;
        }

        $post = get_post($attachment_id);
        if (!$post instanceof \WP_Post) {
            return null;
        }

        $file = get_attached_file($attachment_id);
        $url = wp_get_attachment_url($attachment_id);
        if (!is_string($url) || $url === '') {
            return null;
        }

        $metadata = wp_get_attachment_metadata($attachment_id);
        $mime = (string) get_post_mime_type($attachment_id);
        $filename = is_string($file) && $file !== '' ? basename($file) : basename((string) wp_parse_url($url, PHP_URL_PATH));

        $width = is_array($metadata) && isset($metadata['width']) ? (int) $metadata['width'] : null;
        $height = is_array($metadata) && isset($metadata['height']) ? (int) $metadata['height'] : null;
        $available_sizes = str_starts_with($mime, 'image/') ? $this->available_image_sizes($attachment_id, $metadata, $url) : [];
        $thumbnail_url = $url;
        foreach ($available_sizes as $available_size) {
            if (($available_size['slug'] ?? '') === 'thumbnail' && is_string($available_size['url'] ?? null)) {
                $thumbnail_url = $available_size['url'];
                break;
            }
        }

        return [
            'id' => (string) $attachment_id,
            'attachmentId' => $attachment_id,
            'libraryUrl' => add_query_arg('pixflow_media_id', $attachment_id, admin_url('index.php')),
            'title' => sanitize_text_field(get_the_title($attachment_id) ?: $filename),
            'altText' => sanitize_text_field((string) get_post_meta($attachment_id, '_wp_attachment_image_alt', true)),
            'caption' => sanitize_textarea_field((string) $post->post_excerpt),
            'description' => sanitize_textarea_field((string) $post->post_content),
            'filename' => sanitize_file_name($filename),
            'url' => esc_url_raw($url),
            'mimeType' => sanitize_mime_type($mime),
            'type' => $this->mime_to_type($mime),
            'width' => $width,
            'height' => $height,
            'availableSizes' => $available_sizes,
            'thumbnailUrl' => esc_url_raw($thumbnail_url),
            'orientation' => $width && $height ? ($width === $height ? 'square' : ($width > $height ? 'landscape' : 'portrait')) : null,
            'aspectRatio' => $width && $height ? round($width / $height, 6) : null,
            'status' => sanitize_key($post->post_status),
            'accessible' => current_user_can('read_post', $attachment_id),
            'sizeBytes' => is_string($file) && is_file($file) ? (int) filesize($file) : 0,
            'createdAt' => mysql_to_rfc3339($post->post_date_gmt ?: $post->post_date),
            'modifiedAt' => mysql_to_rfc3339($post->post_modified_gmt ?: $post->post_modified),
            'source' => sanitize_key((string) (get_post_meta($attachment_id, self::META_SOURCE, true) ?: 'wp-library')),
            'projectUuid' => sanitize_text_field((string) get_post_meta($attachment_id, self::META_PROJECT_UUID, true)),
            'prompt' => sanitize_textarea_field((string) get_post_meta($attachment_id, self::META_PROMPT, true)),
            'provider' => sanitize_text_field((string) get_post_meta($attachment_id, self::META_PROVIDER, true)),
            'surface' => sanitize_key((string) get_post_meta($attachment_id, self::META_SURFACE, true)),
            'isPixflowMedia' => get_post_meta($attachment_id, self::META_PIXFLOW_MEDIA, true) === '1',
        ];
    }

    /** @return list<array{slug:string,url:string,width:?int,height:?int}> */
    private function available_image_sizes(int $attachment_id, mixed $metadata, string $full_url): array
    {
        $items = [];
        $full_width = is_array($metadata) && isset($metadata['width']) ? (int) $metadata['width'] : null;
        $full_height = is_array($metadata) && isset($metadata['height']) ? (int) $metadata['height'] : null;
        $items[] = [
            'slug' => 'full',
            'url' => esc_url_raw($full_url),
            'width' => $full_width,
            'height' => $full_height,
        ];
        $size_names = function_exists('get_intermediate_image_sizes') ? get_intermediate_image_sizes() : [];
        foreach (array_values(array_unique(array_filter((array) $size_names, 'is_string'))) as $size_name) {
            $source = wp_get_attachment_image_src($attachment_id, $size_name);
            if (!is_array($source) || !is_string($source[0] ?? null) || $source[0] === '') continue;
            $items[] = [
                'slug' => sanitize_key($size_name),
                'url' => esc_url_raw($source[0]),
                'width' => isset($source[1]) ? (int) $source[1] : null,
                'height' => isset($source[2]) ? (int) $source[2] : null,
            ];
        }
        return $items;
    }

    private function mime_to_type(string $mime): string
    {
        if (str_starts_with($mime, 'image/')) {
            return 'image';
        }
        if (str_starts_with($mime, 'video/')) {
            return 'video';
        }
        if (str_starts_with($mime, 'audio/')) {
            return 'audio';
        }
        return 'file';
    }

    private function load_media_includes(): void
    {
        require_once ABSPATH . 'wp-admin/includes/file.php';
        require_once ABSPATH . 'wp-admin/includes/media.php';
        require_once ABSPATH . 'wp-admin/includes/image.php';
    }
}
