#!/usr/bin/env python3
"""Optional Linux KVM lab preflight probe for Zelavis Firecracker qualification.

Uses Python standard-library modules only (os, fcntl, stat, json, errno).
Opens /dev/kvm read-write with close-on-exec on verified Linux x86_64 hosts,
checks KVM_GET_API_VERSION == 12, and verifies KVM_CREATE_VM(0) returns a valid
VM file descriptor before closing both descriptors on all paths.

Emits one JSON object:
  {"apiVersion": number | null, "vmCreated": boolean, "error": string | null}
Never prints VM data, secrets, or file descriptor numbers.
"""

import errno
import fcntl
import json
import os
import stat
import sys

KVM_DEVICE = "/dev/kvm"
KVM_GET_API_VERSION = 0xAE00
KVM_CREATE_VM = 0xAE01
EXPECTED_KVM_API_VERSION = 12
VERIFIED_ARCHITECTURES = frozenset({"x86_64"})


def _errno_label(code):
    if isinstance(code, int) and code in errno.errorcode:
        return errno.errorcode[code]
    return "EIO"


def probe_kvm(
    device=KVM_DEVICE,
    *,
    uname_fn=os.uname,
    open_fn=os.open,
    fstat_fn=os.fstat,
    ioctl_fn=fcntl.ioctl,
    close_fn=os.close,
):
    """Run the read-write KVM API and empty-VM creation probe.

    Returns a dictionary with keys: apiVersion, vmCreated, error.
    Closes any opened descriptors exactly once on all exit paths.
    """
    info = uname_fn()
    sysname = info.sysname if hasattr(info, "sysname") else info[0]
    machine = info.machine if hasattr(info, "machine") else info[4]
    if sysname != "Linux" or machine not in VERIFIED_ARCHITECTURES:
        return {
            "apiVersion": None,
            "vmCreated": False,
            "error": "EOPNOTSUPP",
        }

    open_flags = os.O_RDWR | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    kvm_fd = None
    vm_fd = None
    api_version = None

    try:
        kvm_fd = open_fn(device, open_flags)
        if not isinstance(kvm_fd, int) or kvm_fd < 0:
            kvm_fd = None
            return {
                "apiVersion": None,
                "vmCreated": False,
                "error": "EIO",
            }

        st = fstat_fn(kvm_fd)
        if not stat.S_ISCHR(st.st_mode):
            return {
                "apiVersion": None,
                "vmCreated": False,
                "error": "ENODEV",
            }
        if (st.st_mode & 0o002) != 0:
            return {
                "apiVersion": None,
                "vmCreated": False,
                "error": "EPERM",
            }

        raw_version = ioctl_fn(kvm_fd, KVM_GET_API_VERSION, 0)
        if not isinstance(raw_version, int):
            return {
                "apiVersion": None,
                "vmCreated": False,
                "error": "EINVAL",
            }
        api_version = raw_version
        if api_version != EXPECTED_KVM_API_VERSION:
            return {
                "apiVersion": api_version,
                "vmCreated": False,
                "error": "EINVAL",
            }

        raw_vm_fd = ioctl_fn(kvm_fd, KVM_CREATE_VM, 0)
        if not isinstance(raw_vm_fd, int) or raw_vm_fd < 0:
            return {
                "apiVersion": api_version,
                "vmCreated": False,
                "error": "EIO",
            }
        vm_fd = raw_vm_fd

        return {
            "apiVersion": api_version,
            "vmCreated": True,
            "error": None,
        }
    except OSError as exc:
        return {
            "apiVersion": api_version,
            "vmCreated": False,
            "error": _errno_label(exc.errno),
        }
    finally:
        if vm_fd is not None:
            fd_to_close = vm_fd
            vm_fd = None
            try:
                close_fn(fd_to_close)
            except OSError:
                pass
        if kvm_fd is not None:
            fd_to_close = kvm_fd
            kvm_fd = None
            try:
                close_fn(fd_to_close)
            except OSError:
                pass


def main():
    result = probe_kvm()
    sys.stdout.write(json.dumps(result) + "\n")
    sys.stdout.flush()
    ok = (
        result.get("apiVersion") == EXPECTED_KVM_API_VERSION
        and result.get("vmCreated") is True
        and result.get("error") is None
    )
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
