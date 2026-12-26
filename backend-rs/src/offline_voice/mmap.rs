#![allow(unsafe_op_in_unsafe_fn, dead_code)]
use std::fs::File;
use std::ops::Deref;
use std::os::unix::io::AsRawFd;

pub struct Mmap {
    ptr: *mut u8,
    len: usize,
}

unsafe impl Send for Mmap {}
unsafe impl Sync for Mmap {}

impl Mmap {
    pub unsafe fn map(file: &File) -> Result<Self, String> {
        let meta = file.metadata().map_err(|e| format!("stat failed: {e}"))?;
        let len = meta.len() as usize;
        if len == 0 {
            return Err("cannot mmap empty file".into());
        }
        let raw = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len,
                libc::PROT_READ,
                libc::MAP_PRIVATE,
                file.as_raw_fd(),
                0,
            )
        };
        if raw == libc::MAP_FAILED || raw.is_null() {
            return Err(format!("libc::mmap failed (len={len})"));
        }
        Ok(Self {
            ptr: raw as *mut u8,
            len,
        })
    }
}

impl Deref for Mmap {
    type Target = [u8];
    #[inline]
    fn deref(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
    }
}

impl Drop for Mmap {
    fn drop(&mut self) {
        if !self.ptr.is_null() && self.len > 0 {
            unsafe {
                let _ = libc::madvise(self.ptr as *mut libc::c_void, self.len, libc::MADV_DONTNEED);
                let _ = libc::munmap(self.ptr as *mut libc::c_void, self.len);
            }
            self.ptr = std::ptr::null_mut();
            self.len = 0;
        }
    }
}
