import React from 'react';

type SvgIconProps = {
  color?: string;
  disabled?: boolean;
  size?: string | number;
};

const MainToolbarCalibration: React.FC<SvgIconProps> = (props) => {
    const { color, size, disabled, ...otherProps } = props;

    const actualColor = color || (disabled ? '#E7E8E9' : '#676869');

    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill={actualColor}
            {...otherProps}
        >
            <path d="M3 20H21V22H3V20Z" />
            <path fillRule="evenodd" clipRule="evenodd" d="M5 2H15V18H5V2ZM7 4V6H13V4H7ZM7 8V11H13V8H7ZM7 13V16H13V13H7Z" />
            <path d="M17 4H20V6H17V4ZM17 9H20V11H17V9ZM17 14H20V16H17V14Z" />
        </svg>
    );
};

export default MainToolbarCalibration;
