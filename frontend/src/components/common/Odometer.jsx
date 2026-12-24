import { memo } from "react";

const Odometer = memo(function Odometer({ value, rollOnChange = false }) {
  // Roll each digit with CSS transforms only. Screen readers receive the final
  // formatted value once; reduced motion disables the reels' animations.
  return (
    <span className="num" aria-label={value}>
      <span className="digit-display" aria-hidden="true">
        {Array.from(value).map((character, index) =>
          /[0-9]/.test(character) ? (
            <span
              className="digit"
              key={rollOnChange ? `${index}:${character}` : index}
            >
              <span
                className="reel"
                style={{
                  "--digit": Number(character),
                  "--delay": Math.min(index * 32, 240) + "ms",
                }}
              >
                {Array.from({ length: 10 }, (_, number) => (
                  <i key={number}>{number}</i>
                ))}
              </span>
            </span>
          ) : (
            <span className="char" key={index}>
              {character}
            </span>
          ),
        )}
      </span>
    </span>
  );
});

export default Odometer;
