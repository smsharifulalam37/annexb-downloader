//! Speed limit: a token bucket shared by every connection it covers.

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

pub struct RateLimiter {
    /// Bytes per second; 0 = unlimited.
    rate: AtomicU64,
    state: Mutex<(f64, Instant)>, // (tokens, last refill)
}

impl RateLimiter {
    pub fn new(bytes_per_sec: u64) -> RateLimiter {
        RateLimiter { rate: AtomicU64::new(bytes_per_sec), state: Mutex::new((bytes_per_sec as f64, Instant::now())) }
    }

    pub fn set_rate(&self, bytes_per_sec: u64) {
        self.rate.store(bytes_per_sec, Ordering::Relaxed);
    }

    pub fn rate(&self) -> u64 {
        self.rate.load(Ordering::Relaxed)
    }

    /// Account for `n` bytes just received, sleeping if over the limit. The bucket holds at
    /// most a quarter second of data, so the speed stays smooth rather than bursty.
    pub async fn take(&self, n: usize) {
        let rate = self.rate();
        if rate == 0 {
            return;
        }
        let wait = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            let cap = rate as f64 / 4.0;
            st.0 = (st.0 + now.duration_since(st.1).as_secs_f64() * rate as f64).min(cap);
            st.1 = now;
            st.0 -= n as f64;
            if st.0 < 0.0 { Duration::from_secs_f64(-st.0 / rate as f64) } else { Duration::ZERO }
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn holds_the_rate() {
        let l = RateLimiter::new(1_000_000); // 1 MB/s
        let t = Instant::now();
        for _ in 0..50 {
            l.take(40_000).await; // 2 MB in total
        }
        let s = t.elapsed().as_secs_f64();
        assert!(s > 1.6 && s < 2.6, "2 MB at 1 MB/s took {s:.2} s");
    }

    #[tokio::test]
    async fn unlimited_never_waits() {
        let l = RateLimiter::new(0);
        let t = Instant::now();
        l.take(100_000_000).await;
        assert!(t.elapsed() < Duration::from_millis(5));
    }
}
