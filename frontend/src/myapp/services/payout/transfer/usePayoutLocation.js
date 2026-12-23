import { useState } from "react";

export default function usePayoutLocation() {
  const [payoutLocation, setPayoutLocation] = useState(null);
  const [locationError, setLocationError] = useState("");
  const [locating, setLocating] = useState(false);
  function locatePayout() {
    if (!navigator.geolocation) {
      setLocationError("Location is unavailable in this browser.");
      return;
    }
    setLocating(true);
    setLocationError("");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setPayoutLocation({
          latitude: position.coords.latitude.toFixed(8),
          longitude: position.coords.longitude.toFixed(8),
        });
        setLocating(false);
      },
      () => {
        setLocationError(
          "Location permission is required to initiate this payout.",
        );
        setLocating(false);
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 },
    );
  }

  return { payoutLocation, locationError, locating, locatePayout };
}
