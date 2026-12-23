# Operator template for a three-node, diskful DRBD 9 resource backing one
# active Zelavis Platform data volume. Replace every __OPERATOR_*__ token
# before deploying. Never enable allow-two-primaries or drop quorum below 2.

resource zelavis-platform {
  protocol C;

  disk {
    on-io-error detach;
    disk-barrier yes;
    disk-flushes yes;
    md-flushes yes;
    fencing resource-and-stonith;
    resync-rate 40M;
  }

  net {
    allow-two-primaries no;
    after-sb-0pri discard-zero-changes;
    after-sb-1pri consensus;
    after-sb-2pri disconnect;
    rr-conflict disconnect;
    cram-hmac-alg sha256;
    shared-secret "__OPERATOR_DRBD_SHARED_SECRET_FILE_OR_VALUE__";
  }

  options {
    auto-promote no;
    quorum majority;
    on-no-quorum io-error;
    on-suspended-primary-output force-secondary;
    quorum-minimum-redundancy 2;
  }

  handlers {
    fence-peer "/usr/lib/drbd/crm-fence-peer.9.sh";
    after-resync-target "/usr/lib/drbd/crm-unfence-peer.9.sh";
  }

  on __OPERATOR_NODE_A_HOST__ {
    node-id 0;
    volume 0 {
      device    /dev/drbd0;
      disk      __OPERATOR_NODE_A_DISK_BY_ID__;
      meta-disk internal;
    }
    address __OPERATOR_NODE_A_PRIVATE_IP__:7789;
  }

  on __OPERATOR_NODE_B_HOST__ {
    node-id 1;
    volume 0 {
      device    /dev/drbd0;
      disk      __OPERATOR_NODE_B_DISK_BY_ID__;
      meta-disk internal;
    }
    address __OPERATOR_NODE_B_PRIVATE_IP__:7789;
  }

  on __OPERATOR_NODE_C_HOST__ {
    node-id 2;
    volume 0 {
      device    /dev/drbd0;
      disk      __OPERATOR_NODE_C_DISK_BY_ID__;
      meta-disk internal;
    }
    address __OPERATOR_NODE_C_PRIVATE_IP__:7789;
  }

  connection-mesh {
    hosts __OPERATOR_NODE_A_HOST__ __OPERATOR_NODE_B_HOST__ __OPERATOR_NODE_C_HOST__;
  }
}
