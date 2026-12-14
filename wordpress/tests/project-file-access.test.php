<?php
declare(strict_types=1);
namespace PixflowDesign\WordPress\Projects {
    class ProjectRepository {
        public function find_by_uuid($id) { return ['id'=>1,'uuid'=>$id]; }
        public function list($args) { return [['id'=>1],['id'=>2]]; }
        public function create($input) { $GLOBALS['owner'] = $input['owner_user_id']; return []; }
    }
    class ProjectVersionRepository { public function find($id) { return ['id'=>$id,'projectId'=>$id===1?1:2]; } public function latest_for_project($id) { return $this->find(1); } }
    class ProjectContextRepository { public function find_by_project($id) { return []; } }
    class ProjectAccessRepository {}
    class ProjectLockRepository {}
    class ProjectPermission { public function can_view($p) { return $GLOBALS['allowed']; } public function can_list() { return true; } }
    class ProjectStorage {
        public function absolute_upload_path($p) { if(str_contains($p,'..'))throw new \InvalidArgumentException(); return $GLOBALS['fixture']; }
        public function version_dir($uuid, $number) { return sys_get_temp_dir(); }
    }
    class ProjectManifest { public function build($p,$v,$c) { return ['version'=>$v]; } }
}
namespace {
    define('ABSPATH',__DIR__);$allowed=true;
    function get_current_user_id() { return 17; }
    require __DIR__.'/../src/Projects/ProjectArchive.php';
    require __DIR__.'/../src/Projects/ProjectService.php';
    $service=new PixflowDesign\WordPress\Projects\ProjectService();
    $fixture=tempnam(sys_get_temp_dir(),'pixflow-access-');file_put_contents($fixture,'private bytes');
    $checks=0;function check($ok,$message){$GLOBALS['checks']++;if(!$ok)throw new RuntimeException($message);}
    try {
        $service->create(['owner_user_id'=>42]);
        check($owner === 17, 'Project ownership comes from the authenticated user.');
        $archive = new PixflowDesign\WordPress\Projects\ProjectArchive();
        $first = $archive->new_version_files('fixture', 1);
        $second = $archive->new_version_files('fixture', 1);
        foreach ($first as $name => $path) {
            file_put_contents($path, 'saved');
            file_put_contents($second[$name], 'conflict');
            unlink($second[$name]);
            check(is_file($path) && file_get_contents($path) === 'saved', 'Concurrent cleanup must preserve ' . $name);
            unlink($path);
        }
        check(($service->manifest_for('fixture',2)['status']??0)===404,'Reject cross-project version ID');
        check(($service->manifest_for('fixture',1)['ok']??false),'Own version works');
        check(($service->manifest_for('fixture',0)['ok']??false),'Latest version works');
        check(($service->stored_file('fixture','files/image.png')['path']??'')===$fixture,'Owner downloads existing bytes');
        $allowed=false;
        check($service->list()['projects']===[],'Private project metadata is filtered from listings');
        check(($service->stored_file('fixture','files/image.png')['status']??0)===404,'Unrelated user cannot download');
        check(($service->manifest_for('fixture',1)['status']??0)===403,'Unrelated user cannot read manifest');
        $allowed=true;
        check(($service->stored_file('fixture','../other')['status']??0)===404,'Traversal cannot download');
        echo "project-file-access: $checks checks passed\n";
    } finally {unlink($fixture);}
}
